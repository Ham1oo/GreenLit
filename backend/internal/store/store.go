package store

import (
	"context"
	"database/sql"

	_ "modernc.org/sqlite"
)

type Store struct {
	db *sql.DB
}

func Open(path string) (*Store, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.Exec(`CREATE TABLE IF NOT EXISTS documents (
		kind TEXT NOT NULL,
		hash TEXT NOT NULL,
		body BLOB NOT NULL,
		PRIMARY KEY (kind, hash)
	) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS signals (
        chain_id INTEGER NOT NULL, contract TEXT NOT NULL, draft TEXT NOT NULL,
        supporter TEXT NOT NULL, signature TEXT NOT NULL,
        PRIMARY KEY (chain_id, contract, draft, supporter)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS login_challenges (
        nonce TEXT PRIMARY KEY, address TEXT NOT NULL, chain INTEGER NOT NULL, issued INTEGER NOT NULL, expires INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY, address TEXT NOT NULL, chain INTEGER NOT NULL, origin TEXT NOT NULL, expires INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS login_challenges_expiry ON login_challenges(expires);
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires)`)
	if err != nil {
		db.Close()
		return nil, err
	}
	s := &Store{db: db}
	if err := s.migrateNotifications(); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error { return s.db.Close() }

func (s *Store) Save(ctx context.Context, metaHash string, meta []byte, disclosureHash string, disclosure []byte) error {
	// SQLite commits both documents together as a single statement.
	_, err := s.db.ExecContext(ctx, `INSERT INTO documents(kind, hash, body)
		VALUES ('metadata', ?, ?), ('disclosures', ?, ?)
		ON CONFLICT(kind, hash) DO NOTHING`, metaHash, meta, disclosureHash, disclosure)
	return err
}

func (s *Store) Read(ctx context.Context, kind, hash string) ([]byte, error) {
	var body []byte
	err := s.db.QueryRowContext(ctx, "SELECT body FROM documents WHERE kind = ? AND hash = ?", kind, hash).Scan(&body)
	return body, err
}

type SignalKey struct {
	ChainID  uint64
	Contract string
	Draft    string
}

func (s *Store) SaveSignal(ctx context.Context, key SignalKey, supporter, signature string) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO signals(chain_id, contract, draft, supporter, signature)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(chain_id, contract, draft, supporter) DO NOTHING`,
		key.ChainID, key.Contract, key.Draft, supporter, signature)
	return err
}

func (s *Store) SignalCount(ctx context.Context, key SignalKey) (int64, error) {
	var count int64
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM signals WHERE chain_id = ? AND contract = ? AND draft = ?`,
		key.ChainID, key.Contract, key.Draft).Scan(&count)
	return count, err
}
