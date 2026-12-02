package httpapi

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/ethereum/go-ethereum/common"
	"greenlit/backend/internal/chain"
	"greenlit/backend/internal/signals"
	"greenlit/backend/internal/store"
)

type requestError struct {
	status  int
	message string
}

func (e *requestError) Error() string { return e.message }

type signalRequest struct {
	DraftHash string `json:"draftHash"`
	Supporter string `json:"supporter"`
	Signature string `json:"signature"`
}

func readSignal(r *http.Request) (*signalRequest, error) {
	data, err := io.ReadAll(http.MaxBytesReader(nil, r.Body, 4<<10))
	if err != nil {
		var limit *http.MaxBytesError
		if errors.As(err, &limit) {
			return nil, &requestError{413, "signal exceeds 4 KiB"}
		}
		return nil, &requestError{400, "cannot read signal"}
	}
	var body signalRequest
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if !json.Valid(data) || dec.Decode(&body) != nil || !addressPattern.MatchString(body.Supporter) {
		return nil, &requestError{400, "expected draftHash, supporter address and signature"}
	}
	return &body, nil
}

func signalKey(d chain.Deployment, hash string) store.SignalKey {
	return store.SignalKey{ChainID: d.ChainID, Contract: strings.ToLower(d.Address.Hex()), Draft: hash}
}

func draftSignals(ctx context.Context, db *store.Store, d chain.Deployment, hash string, input *signalRequest) (map[string]int64, error) {
	hash = strings.ToLower(hash)
	if !hashPattern.MatchString(hash) {
		return nil, &requestError{400, "expected a 32-byte draft hash"}
	}
	if _, err := db.Read(ctx, "metadata", hash); errors.Is(err, sql.ErrNoRows) {
		return nil, &requestError{404, "draft not found"}
	} else if err != nil {
		return nil, err
	}
	key := signalKey(d, hash)
	if input != nil {
		supporter := common.HexToAddress(input.Supporter)
		if err := signals.Verify(d.ChainID, d.Address, common.HexToHash(hash), supporter, input.Signature); err != nil {
			return nil, &requestError{400, err.Error()}
		}
		if err := db.SaveSignal(ctx, key, strings.ToLower(supporter.Hex()), input.Signature); err != nil {
			return nil, err
		}
	}
	count, err := db.SignalCount(ctx, key)
	return map[string]int64{"count": count}, err
}
