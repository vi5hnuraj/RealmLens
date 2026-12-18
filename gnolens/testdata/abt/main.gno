package abt

// Local fixture for the end-to-end decoded m_call proof. The package path and
// Mint signature match the decoded transaction, but this source is local test
// code, not a claim about the historical mainnet package.
var Minted int

func Mint(cur realm, to string, amount int) {
	Minted = Minted + amount
	println("minted", amount, "to", to)
}
