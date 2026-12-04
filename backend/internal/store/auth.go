package store

import (
	"context"
	"database/sql"
)

type Challenge struct {
	Nonce, Address  string
	ChainID         uint64
	Issued, Expires int64
}

type Session struct {
	Address string `json:"address"`
	ChainID uint64 `json:"chainId"`
	Expires int64  `json:"expiresAt"`
}

func (s *Store) Issue(ctx context.Context, c Challenge) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "DELETE FROM login_challenges WHERE expires <= unixepoch()"); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM sessions WHERE expires <= unixepoch()"); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO login_challenges VALUES(?, ?, ?, ?, ?)", c.Nonce, c.Address, c.ChainID, c.Issued, c.Expires); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) Challenge(ctx context.Context, nonce string) (Challenge, error) {
	c := Challenge{Nonce: nonce}
	err := s.db.QueryRowContext(ctx, "SELECT address, chain, issued, expires FROM login_challenges WHERE nonce = ? AND issued <= unixepoch() AND expires > unixepoch()", nonce).Scan(&c.Address, &c.ChainID, &c.Issued, &c.Expires)
	return c, err
}

func (s *Store) SignIn(ctx context.Context, nonce, previousHash, tokenHash, origin string, session Session) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx, "DELETE FROM login_challenges WHERE nonce = ? AND issued <= unixepoch() AND expires > unixepoch()", nonce)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return sql.ErrNoRows
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM sessions WHERE token_hash = ?", previousHash); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO sessions VALUES(?,?,?,?,?)", tokenHash, session.Address, session.ChainID, origin, session.Expires); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) Session(ctx context.Context, tokenHash, origin string) (Session, error) {
	var session Session
	err := s.db.QueryRowContext(ctx, "SELECT address, chain, expires FROM sessions WHERE token_hash = ? AND origin = ? AND expires > unixepoch()", tokenHash, origin).Scan(&session.Address, &session.ChainID, &session.Expires)
	return session, err
}

func (s *Store) SignOut(ctx context.Context, tokenHash string) error {
	_, err := s.db.ExecContext(ctx, "DELETE FROM sessions WHERE token_hash = ?", tokenHash)
	return err
}
