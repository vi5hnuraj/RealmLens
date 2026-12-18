package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/realmlens/gnolens/vm"
)

type reconstructRequest struct {
	PkgDir           string   `json:"pkgDir"`
	PkgPath          string   `json:"pkgPath"`
	TxID             string   `json:"txId"`
	OutDir           string   `json:"outDir"`
	CallFunc         string   `json:"callFunc"`
	CallArgs         []string `json:"callArgs"`
	Caller           string   `json:"caller"`
	CallCoins        string   `json:"callCoins"`
	BlockHeight      int64    `json:"blockHeight"`
	BlockTimestamp   int64    `json:"blockTimestamp"`
	MaxSteps         int      `json:"maxSteps"`
	GasLimit         int64    `json:"gasLimit"`
	Ops              bool     `json:"ops"`
	CallStates       bool     `json:"callStates"`
	TxHash           string   `json:"txHash"`
	Network          string   `json:"network"`
	ReconstructionID string   `json:"reconstructionId"`
}

type reconstructError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type reconstructResponse struct {
	OK               bool              `json:"ok"`
	TraceID          string            `json:"traceId,omitempty"`
	Files            []string          `json:"files,omitempty"`
	Steps            int               `json:"steps,omitempty"`
	Sections         int               `json:"sections,omitempty"`
	Panic            string            `json:"panic,omitempty"`
	ExitError        string            `json:"exitError,omitempty"`
	Metered          bool              `json:"metered"`
	GasUsed          int64             `json:"gasUsed"`
	GasLimit         int64             `json:"gasLimit"`
	OutOfGas         bool              `json:"outOfGas"`
	Source           string            `json:"source"`
	HistoricalReplay bool              `json:"historicalReplay"`
	Error            *reconstructError `json:"error,omitempty"`
}

// reconstructCommand runs one local call-mode reproduction from a JSON request
// on stdin and writes one JSON response to stdout. It never opens a listener.
func reconstructCommand(args []string, in io.Reader, out io.Writer) error {
	_ = args
	limit := io.LimitReader(in, 64*1024+1)
	body, err := io.ReadAll(limit)
	if err != nil {
		return err
	}
	if len(body) > 64*1024 {
		return writeReconstructResponse(out, reconstructResponse{
			OK:    false,
			Error: &reconstructError{Code: "invalid-request", Message: "reconstruction request is too large"},
		})
	}
	var req reconstructRequest
	if err := json.Unmarshal(body, &req); err != nil {
		return writeReconstructResponse(out, reconstructResponse{
			OK:    false,
			Error: &reconstructError{Code: "invalid-request", Message: "reconstruction request is not valid JSON"},
		})
	}
	if strings.TrimSpace(req.PkgDir) == "" || strings.TrimSpace(req.PkgPath) == "" ||
		strings.TrimSpace(req.TxID) == "" || strings.TrimSpace(req.OutDir) == "" ||
		strings.TrimSpace(req.CallFunc) == "" || strings.TrimSpace(req.Caller) == "" {
		return writeReconstructResponse(out, reconstructResponse{
			OK:    false,
			Error: &reconstructError{Code: "invalid-request", Message: "pkgDir, pkgPath, txId, outDir, callFunc and caller are required"},
		})
	}
	if req.Ops {
		return writeReconstructResponse(out, reconstructResponse{
			OK:    false,
			Error: &reconstructError{Code: "invalid-request", Message: "operation-level recording (ops) is not supported in call-mode reconstruction"},
		})
	}
	if req.MaxSteps <= 0 {
		req.MaxSteps = 100_000
	}
	if req.GasLimit <= 0 {
		req.GasLimit = 10_000_000
	}

	res, runErr := vm.Run(vm.Options{
		PkgDir:           req.PkgDir,
		PkgPath:          req.PkgPath,
		TxID:             req.TxID,
		OutDir:           req.OutDir,
		Instruction:      0,
		Locals:           true,
		MaxSteps:         req.MaxSteps,
		Ops:              req.Ops,
		Metered:          true,
		GasLimit:         req.GasLimit,
		CallStates:       req.CallStates,
		Stdout:           io.Discard,
		Mode:             "call",
		CallFunc:         req.CallFunc,
		CallArgs:         req.CallArgs,
		Caller:           req.Caller,
		CallCoins:        req.CallCoins,
		BlockHeight:      req.BlockHeight,
		BlockTimestamp:   req.BlockTimestamp,
		TxHash:           req.TxHash,
		Network:          req.Network,
		ReconstructionID: req.ReconstructionID,
	})

	resp := reconstructResponse{
		OK:               true,
		TraceID:          req.TxID,
		Source:           "local-reproduction",
		HistoricalReplay: false,
	}
	if res != nil {
		resp.Files = res.Files
		resp.Steps = res.Steps
		resp.Sections = res.Sections
		resp.Panic = res.Err
		resp.Metered = res.Metered
		resp.GasUsed = res.GasUsed
		resp.GasLimit = res.GasLimit
	}
	if runErr != nil {
		resp.OK = false
		resp.ExitError = runErr.Error()
		var ce *vm.CallError
		if errorsAs(runErr, &ce) {
			resp.Error = &reconstructError{Code: ce.Code, Message: ce.Message}
		} else {
			resp.Error = &reconstructError{Code: "execution-failed", Message: runErr.Error()}
		}
	}
	return writeReconstructResponse(out, resp)
}

func errorsAs(err error, target **vm.CallError) bool {
	if err == nil {
		return false
	}
	if ce, ok := err.(*vm.CallError); ok {
		*target = ce
		return true
	}
	return false
}

func writeReconstructResponse(out io.Writer, resp reconstructResponse) error {
	body, err := json.Marshal(resp)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintln(out, string(body))
	return err
}

func runReconstructMain() {
	if err := reconstructCommand(os.Args[2:], os.Stdin, os.Stdout); err != nil {
		fail(err)
	}
}
