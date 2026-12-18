package vm

import (
	"encoding/base64"
	"fmt"
	"math"
	"strconv"
	"strings"

	"github.com/cockroachdb/apd/v3"
	gno "github.com/gnolang/gno/gnovm/pkg/gnolang"
	"github.com/gnolang/gno/gnovm/pkg/test"
	testruntime "github.com/gnolang/gno/gnovm/tests/stdlibs/chain/runtime"
	"github.com/gnolang/gno/tm2/pkg/crypto"
	"github.com/gnolang/gno/tm2/pkg/std"
	"github.com/realmlens/gnolens/trace"
)

// CallError reports why a call-mode reproduction could not be prepared.
// Code is a stable machine-readable reason; Message is safe to show to a user.
type CallError struct {
	Code    string
	Message string
}

func (e *CallError) Error() string { return e.Message }

func callError(code, format string, args ...any) *CallError {
	return &CallError{Code: code, Message: fmt.Sprintf(format, args...)}
}

// callPlan is the validated, converted m_call execution prepared for a
// call-mode local reproduction. It mirrors VMKeeper.Call for Gno v1.8.1.
type callPlan struct {
	expr     gno.Expr
	mainPkg  *gno.PackageValue
	pkgPath  string
	function string
	send     std.Coins
	ctx      *testruntime.TestExecContext
}

// prepareCallPlan resolves the target package and function, validates the
// crossing signature and argument list, converts arguments with the same rules
// as VMKeeper.Call, and builds the synthetic call expression. It does not
// mutate package state.
func prepareCallPlan(m *gno.Machine, opts Options) (*callPlan, error) {
	fn := strings.TrimSpace(opts.CallFunc)
	if fn == "" {
		return nil, callError("invalid-function", "call function name is required for call mode")
	}
	if !isGnoIdentifier(fn) {
		return nil, callError("invalid-function", "call function name %q is not a valid identifier", fn)
	}

	pv := m.Store.GetPackage(opts.PkgPath, false)
	if pv == nil {
		return nil, callError("invalid-function", "package %s is not loaded", opts.PkgPath)
	}
	pn, ok := m.Store.GetBlockNode(gno.PackageNodeLocation(opts.PkgPath)).(*gno.PackageNode)
	if !ok || pn == nil {
		return nil, callError("invalid-function", "package node for %s not found", opts.PkgPath)
	}
	ft, err := resolveCallFuncType(m, pn, opts.PkgPath, fn)
	if err != nil {
		return nil, err
	}
	if len(ft.Params) == 0 || ft.Params[0].Type.String() != ".uverse.realm" {
		return nil, callError(
			"non-crossing-function",
			"function %s is non-crossing and cannot be called with MsgCall; query with vm/qeval or use MsgRun",
			fn,
		)
	}

	hasVarg := ft.HasVarg()
	nargs := len(opts.CallArgs) + 1
	var vargType gno.Type
	if !hasVarg {
		if nargs != len(ft.Params) {
			return nil, callError(
				"wrong-arity",
				"wrong number of arguments in call to %s: want %d got %d",
				fn, len(ft.Params)-1, len(opts.CallArgs),
			)
		}
	} else {
		if nargs < len(ft.Params)-1 {
			return nil, callError(
				"wrong-arity",
				"insufficient number of arguments in call to %s: must be at least %d, got %d",
				fn, len(ft.Params)-2, len(opts.CallArgs),
			)
		}
		sliceType, ok := ft.Params[len(ft.Params)-1].Type.(*gno.SliceType)
		if !ok {
			return nil, callError("unsupported-arg-type", "variadic parameter of %s is not a slice", fn)
		}
		vargType = sliceType.Elt
	}

	argTVs := make([]gno.TypedValue, 0, len(opts.CallArgs))
	for i, arg := range opts.CallArgs {
		paramIndex := i + 1
		var argType gno.Type
		if hasVarg && paramIndex >= len(ft.Params)-1 {
			argType = vargType
		} else {
			argType = ft.Params[paramIndex].Type
		}
		if !isSupportedArgType(argType) {
			return nil, callError(
				"unsupported-arg-type",
				"argument %d: type %s cannot be converted safely from a decoded string argument",
				i+1, argType.String(),
			)
		}
		tv, convErr := convertArgToGnoSafe(arg, argType)
		if convErr != nil {
			return nil, callError("invalid-arg", "argument %d: %v", i+1, convErr)
		}
		argTVs = append(argTVs, tv)
	}

	var argsList strings.Builder
	for i := range opts.CallArgs {
		if i > 0 {
			argsList.WriteString(",")
		}
		argsList.WriteString(fmt.Sprintf("arg%d", i))
	}
	var exprText string
	if argsList.Len() == 0 {
		exprText = fmt.Sprintf("pkg.%s(cross)", fn)
	} else {
		exprText = fmt.Sprintf("pkg.%s(cross,%s)", fn, argsList.String())
	}

	xn, parseErr := parseCallExprSafe(m, exprText)
	if parseErr != nil {
		return nil, callError("invalid-function", "cannot build call expression for %s: %v", fn, parseErr)
	}
	cx, ok := xn.(*gno.CallExpr)
	if !ok {
		return nil, callError("invalid-function", "call expression for %s is not a call", fn)
	}
	if len(cx.Args) != len(argTVs)+1 {
		return nil, callError("invalid-function", "call expression for %s has %d arguments, want %d", fn, len(cx.Args), len(argTVs)+1)
	}
	// The keeper replaces the synthesized first argument with the internal
	// .origin sentinel. At preprocess it lowers to the with-cross form, so
	// the call is an origin MsgCall rather than an ordinary realm call.
	cx.Args[0] = gno.Nx(".origin")
	for i := range argTVs {
		cx.Args[i+1] = &gno.ConstExpr{TypedValue: argTVs[i]}
	}

	mpn := gno.NewPackageNode("main", "", nil)
	mpn.Define("pkg", gno.TypedValue{T: &gno.PackageType{}, V: pv})
	alloc := m.Alloc
	if alloc == nil {
		alloc = m.Store.GetAllocator()
	}
	mpv := mpn.NewPackage(alloc)

	return &callPlan{
		expr:     xn,
		mainPkg:  mpv,
		pkgPath:  opts.PkgPath,
		function: fn,
	}, nil
}

func resolveCallFuncType(m *gno.Machine, pn *gno.PackageNode, pkgPath, fn string) (ft *gno.FuncType, err error) {
	defer func() {
		if r := recover(); r != nil {
			ft = nil
			err = callError("invalid-function", "function %s.%s not found: %v", pkgPath, fn, r)
		}
	}()
	typ := pn.GetStaticTypeOf(m.Store, gno.Name(fn))
	ft, ok := typ.(*gno.FuncType)
	if !ok || ft == nil {
		return nil, callError("invalid-function", "function %s.%s not found", pkgPath, fn)
	}
	return ft, nil
}

func parseCallExprSafe(m *gno.Machine, exprText string) (xn gno.Expr, err error) {
	defer func() {
		if r := recover(); r != nil {
			xn = nil
			err = fmt.Errorf("%v", r)
		}
	}()
	return m.MustParseExpr(exprText), nil
}

func convertArgToGnoSafe(arg string, argT gno.Type) (tv gno.TypedValue, err error) {
	defer func() {
		if r := recover(); r != nil {
			tv = gno.TypedValue{}
			err = fmt.Errorf("%v", r)
		}
	}()
	return convertArgToGno(arg, argT), nil
}

func isGnoIdentifier(s string) bool {
	if s == "" {
		return false
	}
	for i, r := range s {
		if r == '_' || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') {
			continue
		}
		if i > 0 && r >= '0' && r <= '9' {
			continue
		}
		return false
	}
	return true
}

// isSupportedArgType mirrors the explicit conversion set of
// VMKeeper.Call / convertArgToGno. Anything else is rejected instead of guessed.
func isSupportedArgType(argT gno.Type) bool {
	switch bt := gno.BaseOf(argT).(type) {
	case gno.PrimitiveType:
		switch bt {
		case gno.BoolType, gno.StringType,
			gno.IntType, gno.Int8Type, gno.Int16Type, gno.Int32Type, gno.Int64Type,
			gno.UintType, gno.Uint8Type, gno.Uint16Type, gno.Uint32Type, gno.Uint64Type,
			gno.Float32Type, gno.Float64Type:
			return true
		}
	case *gno.ArrayType:
		return bt.Elt == gno.Uint8Type
	case *gno.SliceType:
		return bt.Elt == gno.Uint8Type
	}
	return false
}

func assertNoPlusPrefix(s string) {
	if strings.HasPrefix(s, "+") {
		panic("numbers cannot start with +")
	}
}

// assertIntegerArgFormat refuses an integer argument that is not the one spelling
// its value formats to, such as "-0" or "007", so one value has one argument.
func assertIntegerArgFormat(kind, arg, want string) {
	if arg != want {
		panic(fmt.Sprintf(
			"error parsing %s %q: not in canonical form, want %q",
			kind, arg, want))
	}
}

// maxFloatArgLen matches the pinned Gno v1.8.1 convert.go bound.
const maxFloatArgLen = 1024

// convertArgToGno is a faithful port of the pinned Gno v1.8.1
// gno.land/pkg/sdk/vm/convert.go conversion applied to MsgCall arguments.
func convertArgToGno(arg string, argT gno.Type) (tv gno.TypedValue) {
	tv.T = argT
	switch bt := gno.BaseOf(argT).(type) {
	case gno.PrimitiveType:
		switch bt {
		case gno.BoolType:
			switch arg {
			case "true":
				tv.SetBool(true)
				return
			case "false":
				tv.SetBool(false)
				return
			default:
				panic(fmt.Sprintf("unexpected bool value %q", arg))
			}
		case gno.StringType:
			tv.SetString(gno.StringValue(arg))
			return
		case gno.IntType:
			i64, err := strconv.ParseInt(arg, 10, 64)
			if err != nil {
				panic(fmt.Sprintf("error parsing int %q: %v", arg, err))
			}
			assertIntegerArgFormat("int", arg, strconv.FormatInt(i64, 10))
			tv.SetInt(i64)
			return
		case gno.Int8Type:
			i8, err := strconv.ParseInt(arg, 10, 8)
			if err != nil {
				panic(fmt.Sprintf("error parsing int8 %q: %v", arg, err))
			}
			assertIntegerArgFormat("int8", arg, strconv.FormatInt(i8, 10))
			tv.SetInt8(int8(i8))
			return
		case gno.Int16Type:
			i16, err := strconv.ParseInt(arg, 10, 16)
			if err != nil {
				panic(fmt.Sprintf("error parsing int16 %q: %v", arg, err))
			}
			assertIntegerArgFormat("int16", arg, strconv.FormatInt(i16, 10))
			tv.SetInt16(int16(i16))
			return
		case gno.Int32Type:
			i32, err := strconv.ParseInt(arg, 10, 32)
			if err != nil {
				panic(fmt.Sprintf("error parsing int32 %q: %v", arg, err))
			}
			assertIntegerArgFormat("int32", arg, strconv.FormatInt(i32, 10))
			tv.SetInt32(int32(i32))
			return
		case gno.Int64Type:
			i64, err := strconv.ParseInt(arg, 10, 64)
			if err != nil {
				panic(fmt.Sprintf("error parsing int64 %q: %v", arg, err))
			}
			assertIntegerArgFormat("int64", arg, strconv.FormatInt(i64, 10))
			tv.SetInt64(i64)
			return
		case gno.UintType:
			u64, err := strconv.ParseUint(arg, 10, 64)
			if err != nil {
				panic(fmt.Sprintf("error parsing uint %q: %v", arg, err))
			}
			assertIntegerArgFormat("uint", arg, strconv.FormatUint(u64, 10))
			tv.SetUint(u64)
			return
		case gno.Uint8Type:
			u8, err := strconv.ParseUint(arg, 10, 8)
			if err != nil {
				panic(fmt.Sprintf("error parsing uint8 %q: %v", arg, err))
			}
			assertIntegerArgFormat("uint8", arg, strconv.FormatUint(u8, 10))
			tv.SetUint8(uint8(u8))
			return
		case gno.Uint16Type:
			u16, err := strconv.ParseUint(arg, 10, 16)
			if err != nil {
				panic(fmt.Sprintf("error parsing uint16 %q: %v", arg, err))
			}
			assertIntegerArgFormat("uint16", arg, strconv.FormatUint(u16, 10))
			tv.SetUint16(uint16(u16))
			return
		case gno.Uint32Type:
			u32, err := strconv.ParseUint(arg, 10, 32)
			if err != nil {
				panic(fmt.Sprintf("error parsing uint32 %q: %v", arg, err))
			}
			assertIntegerArgFormat("uint32", arg, strconv.FormatUint(u32, 10))
			tv.SetUint32(uint32(u32))
			return
		case gno.Uint64Type:
			u64, err := strconv.ParseUint(arg, 10, 64)
			if err != nil {
				panic(fmt.Sprintf("error parsing uint64 %q: %v", arg, err))
			}
			assertIntegerArgFormat("uint64", arg, strconv.FormatUint(u64, 10))
			tv.SetUint64(u64)
			return
		case gno.Float32Type:
			value := convertFloat(arg, 32)
			tv.SetFloat32(math.Float32bits(float32(value)))
			return
		case gno.Float64Type:
			value := convertFloat(arg, 64)
			tv.SetFloat64(math.Float64bits(value))
			return
		default:
			panic(fmt.Sprintf("unexpected primitive type %s", bt.String()))
		}
	case *gno.ArrayType:
		if bt.Elt == gno.Uint8Type {
			if want := base64.StdEncoding.EncodedLen(bt.Len); len(arg) != want {
				panic(fmt.Sprintf(
					"array length mismatch: declared [%d]byte, got a %d byte argument, want %d",
					bt.Len, len(arg), want))
			}
			bz, err := base64.StdEncoding.DecodeString(arg)
			if err != nil {
				panic(fmt.Sprintf("error parsing byte array %q: %v", arg, err))
			}
			if len(bz) != bt.Len {
				panic(fmt.Sprintf("array length mismatch: declared [%d]byte, got %d bytes", bt.Len, len(bz)))
			}
			tv.V = &gno.ArrayValue{Data: bz}
			return
		}
		panic("unexpected array type in contract arg")
	case *gno.SliceType:
		if bt.Elt == gno.Uint8Type {
			bz, err := base64.StdEncoding.DecodeString(arg)
			if err != nil {
				panic(fmt.Sprintf("error parsing byte array %q: %v", arg, err))
			}
			tv.V = &gno.SliceValue{
				Base:   &gno.ArrayValue{Data: bz},
				Offset: 0,
				Length: len(bz),
				Maxcap: len(bz),
			}
			return
		}
		panic("unexpected slice type in contract arg")
	default:
		panic(fmt.Sprintf("unexpected type in contract arg: %v", argT))
	}
}

func convertFloat(value string, precision int) float64 {
	assertNoPlusPrefix(value)
	if len(value) > maxFloatArgLen {
		panic(fmt.Sprintf(
			"error parsing float%d: argument is %d bytes, over the %d byte limit",
			precision, len(value), maxFloatArgLen))
	}
	dec, _, err := apd.NewFromString(value)
	if err != nil {
		panic(fmt.Sprintf("error parsing float%d %q: %v", precision, value, err))
	}
	if dec.Form != apd.Finite {
		panic(fmt.Sprintf("error parsing float%d %q: NaN and Inf are not accepted", precision, value))
	}
	f64, err := strconv.ParseFloat(dec.String(), precision)
	if err != nil {
		panic(fmt.Sprintf("error value exceeds float%d precision %q: %v", precision, value, err))
	}
	if f64 == 0 {
		f64 = 0
	}
	return f64
}

// configureCallContext seeds the Gno test execution context with decoded
// transaction values. The Gno test banker credits the attached coins to the
// target realm only; sender balance history is intentionally not modeled.
func configureCallContext(m *gno.Machine, opts Options) (*testruntime.TestExecContext, std.Coins, error) {
	caller := strings.TrimSpace(opts.Caller)
	if caller == "" {
		return nil, nil, callError("invalid-caller", "caller is required for call mode")
	}
	if _, err := crypto.AddressFromBech32(caller); err != nil {
		return nil, nil, callError("invalid-caller", "invalid caller address %q: %v", caller, err)
	}
	var send std.Coins
	if coinText := strings.TrimSpace(opts.CallCoins); coinText != "" {
		coins, err := std.ParseCoins(coinText)
		if err != nil {
			return nil, nil, callError("invalid-coins", "invalid attached coins %q: %v", opts.CallCoins, err)
		}
		send = coins
	}
	if opts.BlockHeight < 0 {
		return nil, nil, callError("invalid-context", "block height must not be negative")
	}
	if opts.BlockTimestamp < 0 {
		return nil, nil, callError("invalid-context", "block timestamp must not be negative")
	}
	ctx, ok := m.Context.(*testruntime.TestExecContext)
	if !ok || ctx == nil {
		return nil, nil, callError("invalid-context", "call mode requires the Gno test execution context")
	}

	pkgAddr := gno.DerivePkgBech32Addr(opts.PkgPath)
	ctx.OriginCaller = crypto.Bech32Address(caller)
	ctx.OriginSend = send
	ctx.OriginSendSpent = new(std.Coins)
	ctx.OriginSendObserved = new(bool)
	ctx.OriginSendRecipient = pkgAddr
	ctx.OriginSendRecipientPath = opts.PkgPath
	if opts.BlockHeight > 0 {
		ctx.Height = opts.BlockHeight
	}
	if opts.BlockTimestamp > 0 {
		ctx.Timestamp = opts.BlockTimestamp
	}
	if banker, ok := ctx.Banker.(*testruntime.TestBanker); ok {
		banker.CoinTable[pkgAddr] = send
	}
	return ctx, send, nil
}

// runCallPlan evaluates the synthetic call and mirrors VMKeeper.Call's
// unobserved-send rejection. A Gno panic becomes the trace error text.
func runCallPlan(m *gno.Machine, plan *callPlan) (errText string) {
	defer func() {
		if r := recover(); r != nil {
			errText = panicText(m, r)
		}
	}()
	m.SetActivePackage(plan.mainPkg)
	m.Eval(plan.expr)
	if !plan.send.IsZero() && plan.ctx != nil && plan.ctx.OriginSendObserved != nil && !*plan.ctx.OriginSendObserved {
		return fmt.Sprintf(
			"%s sent to %s.%s, which never read the send-envelope",
			plan.send.String(), plan.pkgPath, plan.function)
	}
	return ""
}

// reconstructionInputsFor snapshots the local call-mode inputs for run
// metadata. It never invents values: fields come from Options and parsed coins.
func reconstructionInputsFor(opts Options) *trace.ReconstructionInputs {
	args := make([]string, len(opts.CallArgs))
	copy(args, opts.CallArgs)
	coins := make([]trace.ReconstructionCoin, 0)
	if coinText := strings.TrimSpace(opts.CallCoins); coinText != "" {
		if parsed, err := std.ParseCoins(coinText); err == nil {
			for _, coin := range parsed {
				coins = append(coins, trace.ReconstructionCoin{
					Denom:  coin.Denom,
					Amount: strconv.FormatInt(coin.Amount, 10),
				})
			}
		}
	}
	return &trace.ReconstructionInputs{
		Package:            opts.PkgPath,
		Function:           opts.CallFunc,
		Args:               args,
		Caller:             opts.Caller,
		CallerVerification: "not-verified",
		Coins:              coins,
		BlockHeight:        opts.BlockHeight,
		BlockTimestamp:     opts.BlockTimestamp,
	}
}

// callAssumptions builds the visible assumptions carried by a call-mode run.
func callAssumptions(opts Options) []string {
	assumptions := []string{
		"LOCAL REPRODUCTION: Missing historical state — no chain state, package variables, prior transactions, or block history are replayed; the run starts from fresh local package initialization.",
		"Local .gno source is used as loaded from PkgDir; the VM run does not verify it against the on-chain source for the transaction height.",
		"Caller is the decoded transaction sender; transaction signatures are not verified locally.",
		"Chain ID, chain domain, node parameters and session account use Gno test defaults; they are not decoded from the transaction.",
	}
	if strings.TrimSpace(opts.CallCoins) != "" {
		assumptions = append(assumptions,
			"Attached coins are credited to the target realm address in a local test banker; sender balance history is not modeled.")
	} else {
		assumptions = append(assumptions, "No coins are attached; the local test banker holds no balance history.")
	}
	if opts.BlockHeight > 0 || opts.BlockTimestamp > 0 {
		assumptions = append(assumptions, fmt.Sprintf(
			"Block height %d and timestamp %d are used where nonzero; a zero value keeps the Gno test default (height %d, timestamp %d).",
			opts.BlockHeight, opts.BlockTimestamp, test.DefaultHeight, test.DefaultTimestamp))
	} else {
		assumptions = append(assumptions, fmt.Sprintf(
			"Block height and timestamp use Gno test defaults (height %d, timestamp %d).",
			test.DefaultHeight, test.DefaultTimestamp))
	}
	return assumptions
}
