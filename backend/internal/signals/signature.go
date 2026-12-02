// Package signals verifies the MetaMask EIP-712 message used for a draft.
package signals

import (
	"errors"
	"math/big"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/common/math"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/signer/core/apitypes"
)

// Verify rebuilds the domain from the server's deployment. Including the
// supporter in the signed message binds the claimed address to that message.
func Verify(chainID uint64, contract common.Address, draft common.Hash, supporter common.Address, signature string) error {
	id := math.HexOrDecimal256(*new(big.Int).SetUint64(chainID))
	typed := apitypes.TypedData{
		Types: apitypes.Types{
			"EIP712Domain": {{Name: "name", Type: "string"}, {Name: "version", Type: "string"}, {Name: "chainId", Type: "uint256"}, {Name: "verifyingContract", Type: "address"}},
			"Signal":       {{Name: "action", Type: "string"}, {Name: "draftHash", Type: "bytes32"}, {Name: "supporter", Type: "address"}},
		},
		PrimaryType: "Signal",
		Domain:      apitypes.TypedDataDomain{Name: "GreenLit", Version: "1", ChainId: &id, VerifyingContract: contract.Hex()},
		Message:     apitypes.TypedDataMessage{"action": "Say YES", "draftHash": draft.Hex(), "supporter": supporter.Hex()},
	}
	digest, _, err := apitypes.TypedDataAndHash(typed)
	if err != nil {
		return err
	}
	sig, err := hexutil.Decode(signature)
	if err != nil || len(sig) != crypto.SignatureLength || (sig[64] != 27 && sig[64] != 28) {
		return errors.New("invalid signature format")
	}
	sig[64] -= 27
	if !crypto.ValidateSignatureValues(sig[64], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:64]), true) {
		return errors.New("invalid signature values")
	}
	pub, err := crypto.SigToPub(digest, sig)
	if err != nil || crypto.PubkeyToAddress(*pub) != supporter {
		return errors.New("signature does not match the expected Say YES message and supporter")
	}
	return nil
}
