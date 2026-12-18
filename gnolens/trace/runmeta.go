package trace

import (
	"encoding/json"
	"fmt"
	"os"
)

// RunMeta describes how one local run was executed. It lets a reader tell a
// metered run from an unmetered one without guessing from zero readings.
type RunMeta struct {
	FormatVersion int    `json:"formatVersion"`
	TraceID       string `json:"traceId"`
	Package       string `json:"package"`
	Instruction   uint64 `json:"instruction"`
	// ExecutionMode is omitted for legacy main-mode runs. Call-mode local
	// reproductions set it to "call".
	ExecutionMode string `json:"executionMode,omitempty"`
	// Source is "local-reproduction" for call-mode local runs.
	Source string `json:"source,omitempty"`
	// LocalReproduction is true for call-mode local executions.
	LocalReproduction bool `json:"localReproduction,omitempty"`
	// HistoricalReplay is present and false for call-mode runs. Legacy
	// main-mode metadata omits it so the existing format stays unchanged.
	HistoricalReplay *bool `json:"historicalReplay,omitempty"`
	// Assumptions records execution-context limitations for local reproduction.
	Assumptions []string `json:"assumptions,omitempty"`
	// ReconstructionInputs records the exact local call-mode inputs for
	// comparison. It is omitted for legacy main-mode and old call traces.
	ReconstructionInputs *ReconstructionInputs `json:"reconstructionInputs,omitempty"`
	// Optional link back to the source transaction and reconstruction record.
	TxHash           string `json:"txHash,omitempty"`
	Network          string `json:"network,omitempty"`
	ReconstructionID string `json:"reconstructionId,omitempty"`
	// Metered is true only when a real gas meter was installed on the machine.
	Metered bool `json:"metered"`
	// GasLimit is the meter limit, 0 when the meter had no limit.
	GasLimit int64 `json:"gasLimit"`
	// GasUsed is the meter reading at the end of the run. It is 0 when
	// Metered is false, and the reader must not show it as a measurement.
	GasUsed  int64  `json:"gasUsed"`
	OutOfGas bool   `json:"outOfGas,omitempty"`
	Steps    int    `json:"steps"`
	Sections int    `json:"sections"`
	Panic    string `json:"panic,omitempty"`
	// Engine names the tool that wrote the run, and Version its meta format.
	Engine  string `json:"engine"`
	Version string `json:"version"`
}

// ReconstructionCoin is one attached coin in local call-mode inputs.
type ReconstructionCoin struct {
	Denom  string `json:"denom"`
	Amount string `json:"amount"`
}

// ReconstructionInputs is the local input snapshot for a call-mode local
// reproduction. The caller is decoded, not signature-verified.
type ReconstructionInputs struct {
	Package            string               `json:"package"`
	Function           string               `json:"function"`
	Args               []string             `json:"args"`
	Caller             string               `json:"caller"`
	CallerVerification string               `json:"callerVerification"`
	Coins              []ReconstructionCoin `json:"coins"`
	BlockHeight        int64                `json:"blockHeight"`
	BlockTimestamp     int64                `json:"blockTimestamp"`
}

// RunFormatVersion is the version of this metadata file.
const RunFormatVersion = 1

// RunFileName names the run metadata:
//
//	{tx}_{instruction}_{program}_run.json
func RunFileName(tx string, instruction uint8, program string) string {
	return fmt.Sprintf("%s_%d_%s_run.json", tx, instruction, program)
}

// SaveRunMeta writes the run metadata as indented JSON to one file.
func SaveRunMeta(meta RunMeta, path string) error {
	body, err := json.MarshalIndent(meta, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal run meta: %w", err)
	}
	return os.WriteFile(path, body, 0o644)
}

// LoadRunMeta reads one run metadata file from disk.
func LoadRunMeta(path string) (RunMeta, error) {
	body, err := os.ReadFile(path)
	if err != nil {
		return RunMeta{}, err
	}
	var meta RunMeta
	if err := json.Unmarshal(body, &meta); err != nil {
		return RunMeta{}, fmt.Errorf("decode run meta %s: %w", path, err)
	}
	return meta, nil
}
