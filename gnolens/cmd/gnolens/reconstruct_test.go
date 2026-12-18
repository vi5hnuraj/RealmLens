package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestReconstructCommandCallMode(t *testing.T) {
	outDir := t.TempDir()
	req := map[string]any{
		"pkgDir":           filepath.Join("..", "..", "testdata", "callctx"),
		"pkgPath":          "gno.land/r/demo/callctx",
		"txId":             "tx-recon-test-m0",
		"outDir":           outDir,
		"callFunc":         "Inspect",
		"callArgs":         []string{},
		"caller":           "g1d8yap89zasfcpfhvr7mrgqlsgve4zyw46pfzau",
		"callCoins":        "10ugnot",
		"blockHeight":      42,
		"blockTimestamp":   1700000000,
		"maxSteps":         1000,
		"gasLimit":         10000000,
		"ops":              false,
		"callStates":       true,
		"txHash":           "test-hash",
		"network":          "testnet",
		"reconstructionId": "0123456789abcdef0123456789abcdef",
	}
	body, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := reconstructCommand(nil, bytes.NewReader(body), &out); err != nil {
		t.Fatal(err)
	}
	var resp reconstructResponse
	if err := json.Unmarshal(out.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.OK || resp.TraceID != "tx-recon-test-m0" {
		t.Fatalf("unexpected response: %+v", resp)
	}
	if resp.Source != "local-reproduction" || resp.HistoricalReplay || len(resp.Files) == 0 {
		t.Fatalf("expected local reproduction files, got %+v", resp)
	}
	matches, err := filepath.Glob(filepath.Join(outDir, "*_run.json"))
	if err != nil || len(matches) != 1 {
		t.Fatalf("expected one run metadata file, got %v (%v)", matches, err)
	}
	raw, err := os.ReadFile(matches[0])
	if err != nil {
		t.Fatalf("read run metadata: %v", err)
	}
	var meta map[string]any
	if err := json.Unmarshal(raw, &meta); err != nil {
		t.Fatal(err)
	}
	if meta["localReproduction"] != true || meta["historicalReplay"] != false ||
		meta["source"] != "local-reproduction" || meta["txHash"] != "test-hash" ||
		meta["network"] != "testnet" || meta["reconstructionId"] != "0123456789abcdef0123456789abcdef" {
		t.Fatalf("unexpected run metadata: %v", meta)
	}
	inputs, ok := meta["reconstructionInputs"].(map[string]any)
	if !ok || inputs["caller"] != "g1d8yap89zasfcpfhvr7mrgqlsgve4zyw46pfzau" ||
		inputs["callerVerification"] != "not-verified" {
		t.Fatalf("unexpected reconstruction inputs: %v", meta["reconstructionInputs"])
	}
	if !strings.Contains(strings.Join(resp.Files, ","), "_run.json") {
		t.Fatalf("expected run file in response: %v", resp.Files)
	}
}

func TestReconstructCommandRejectsUnsupportedCall(t *testing.T) {
	req := `{"pkgDir":"../../testdata/callargs","pkgPath":"gno.land/r/demo/callargs","txId":"tx-bad","outDir":"` + t.TempDir() + `","callFunc":"NonCrossing","callArgs":["1"],"caller":"g1d8yap89zasfcpfhvr7mrgqlsgve4zyw46pfzau"}`
	var out bytes.Buffer
	if err := reconstructCommand(nil, strings.NewReader(req), &out); err != nil {
		t.Fatal(err)
	}
	var resp reconstructResponse
	if err := json.Unmarshal(out.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.OK || resp.Error == nil || resp.Error.Code != "non-crossing-function" {
		t.Fatalf("expected non-crossing-function error, got %+v", resp)
	}
}
