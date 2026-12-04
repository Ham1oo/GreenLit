package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"

	"greenlit/backend/internal/chain"
)

func (s *Store) migrateNotifications() error {
	_, err := s.db.Exec(`
 CREATE TABLE IF NOT EXISTS notification_clocks(deployment TEXT PRIMARY KEY, time INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS notification_cursors(deployment TEXT PRIMARY KEY, block INTEGER NOT NULL, hash TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS notification_events(deployment TEXT NOT NULL, tx TEXT NOT NULL, idx INTEGER NOT NULL, block INTEGER NOT NULL, body BLOB NOT NULL, PRIMARY KEY(deployment,tx,idx));
 CREATE TABLE IF NOT EXISTS notifications(id TEXT PRIMARY KEY, recipient TEXT NOT NULL, deployment TEXT NOT NULL, campaign TEXT NOT NULL, kind TEXT NOT NULL, time INTEGER NOT NULL, body BLOB NOT NULL, read_at INTEGER, valid INTEGER NOT NULL DEFAULT 1, timer INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS notifications_recipient ON notifications(recipient,valid,time);
 CREATE TABLE IF NOT EXISTS notification_settings(recipient TEXT PRIMARY KEY, reminders INTEGER NOT NULL DEFAULT 1);
 INSERT OR IGNORE INTO schema_migrations VALUES(1);`)
	return err
}

type Notification struct {
	ID          string `json:"id"`
	Recipient   string `json:"-"`
	Deployment  string `json:"deployment"`
	ChainID     uint64 `json:"chainId"`
	Campaign    string `json:"campaignId"`
	Kind        string `json:"kind"`
	Time        uint64 `json:"time"`
	Title       string `json:"title"`
	Project     string `json:"project"`
	Body        string `json:"body"`
	Action      string `json:"action"`
	URL         string `json:"url"`
	Deadline    uint64 `json:"deadline,omitempty"`
	Transaction string `json:"transaction,omitempty"`
	Read        bool   `json:"read"`
	Timer       bool   `json:"-"`
}

func (s *Store) Cursor(ctx context.Context, dep string) (uint64, string, error) {
	var block uint64
	var hash string
	err := s.db.QueryRowContext(ctx, "SELECT block,hash FROM notification_cursors WHERE deployment=?", dep).Scan(&block, &hash)
	if err == sql.ErrNoRows {
		return 0, "", nil
	}
	return block, hash, err
}

// Events and cursor commit together. Projection can safely be replayed after a crash.
func (s *Store) IndexBatch(ctx context.Context, dep string, block uint64, hash string, events []chain.Event) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, e := range events {
		raw, err := json.Marshal(e)
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO notification_events VALUES(?,?,?,?,?)", dep, e.Transaction, e.Index, e.Block, raw); err != nil {
			return err
		}
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO notification_cursors VALUES(?,?,?) ON CONFLICT(deployment) DO UPDATE SET block=excluded.block,hash=excluded.hash", dep, block, hash); err != nil {
		return err
	}
	return tx.Commit()
}
func (s *Store) ResetIndex(ctx context.Context, dep string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, q := range []string{"UPDATE notifications SET valid=0 WHERE deployment=?", "DELETE FROM notification_events WHERE deployment=?", "DELETE FROM notification_cursors WHERE deployment=?"} {
		if _, err = tx.ExecContext(ctx, q, dep); err != nil {
			return err
		}
	}
	return tx.Commit()
}
func (s *Store) IndexedEvents(ctx context.Context, dep string) ([]chain.Event, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT body FROM notification_events WHERE deployment=? ORDER BY block,idx", dep)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	events := []chain.Event{}
	for rows.Next() {
		var raw []byte
		var e chain.Event
		if err = rows.Scan(&raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(raw, &e); err != nil {
			return nil, err
		}
		events = append(events, e)
	}
	return events, rows.Err()
}

// Replace current reminders atomically; confirmed event notifications preserve read_at on replay.
func (s *Store) ProjectNotifications(ctx context.Context, dep string, items []Notification) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "UPDATE notifications SET valid=0 WHERE deployment=? AND timer=1", dep); err != nil {
		return err
	}
	for _, n := range items {
		n.Recipient = strings.ToLower(n.Recipient)
		raw, err := json.Marshal(n)
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO notifications(id,recipient,deployment,campaign,kind,time,body,timer) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,valid=1`, n.ID, n.Recipient, dep, n.Campaign, n.Kind, n.Time, raw, n.Timer); err != nil {
			return err
		}
	}
	return tx.Commit()
}
func (s *Store) Notifications(ctx context.Context, recipient string) ([]Notification, int, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT body,read_at IS NOT NULL FROM notifications WHERE recipient=? AND valid=1 ORDER BY time DESC,id DESC", strings.ToLower(recipient))
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := []Notification{}
	unread := 0
	for rows.Next() {
		var raw []byte
		var read bool
		var n Notification
		if err = rows.Scan(&raw, &read); err != nil {
			return nil, 0, err
		}
		if err = json.Unmarshal(raw, &n); err != nil {
			return nil, 0, err
		}
		n.Read = read
		items = append(items, n)
	}
	if err = rows.Err(); err != nil {
		return nil, 0, err
	}
	rows.Close()
	err = s.db.QueryRowContext(ctx, "SELECT count(*) FROM notifications WHERE recipient=? AND valid=1 AND read_at IS NULL", strings.ToLower(recipient)).Scan(&unread)
	return items, unread, err
}
func (s *Store) ReadNotification(ctx context.Context, recipient, id string) error {
	q := "UPDATE notifications SET read_at=COALESCE(read_at,unixepoch()) WHERE recipient=? AND valid=1"
	args := []any{strings.ToLower(recipient)}
	if id != "" {
		q += " AND id=?"
		args = append(args, id)
	}
	res, err := s.db.ExecContext(ctx, q, args...)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err == nil && n == 0 && id != "" {
		return sql.ErrNoRows
	}
	return err
}
func (s *Store) Reminders(ctx context.Context, recipient string) (bool, error) {
	var enabled bool
	err := s.db.QueryRowContext(ctx, "SELECT reminders FROM notification_settings WHERE recipient=?", strings.ToLower(recipient)).Scan(&enabled)
	if err == sql.ErrNoRows {
		return true, nil
	}
	return enabled, err
}
func (s *Store) SetReminders(ctx context.Context, recipient string, enabled bool) error {
	_, err := s.db.ExecContext(ctx, "INSERT INTO notification_settings VALUES(?,?) ON CONFLICT(recipient) DO UPDATE SET reminders=excluded.reminders", strings.ToLower(recipient), enabled)
	return err
}

func (s *Store) SetNotificationClock(ctx context.Context, dep string, at uint64) error {
	_, err := s.db.ExecContext(ctx, "INSERT INTO notification_clocks VALUES(?,?) ON CONFLICT(deployment) DO UPDATE SET time=excluded.time", dep, at)
	return err
}
func (s *Store) NotificationClock(ctx context.Context) (uint64, error) {
	var at uint64
	err := s.db.QueryRowContext(ctx, "SELECT max(unixepoch(), COALESCE(max(time),0)) FROM notification_clocks").Scan(&at)
	return at, err
}
