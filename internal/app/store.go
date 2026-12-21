package app

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"

	_ "modernc.org/sqlite"
)

func openDB(dataDir string) (*sql.DB, error) {
	if err := os.MkdirAll(filepath.Join(dataDir, "files"), 0700); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", filepath.Join(dataDir, "scribe.db"))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err = db.Exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;"); err == nil {
		err = migrate(db)
	}
	if err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

// Version zero is also used to build isolated upgrade fixtures.
func bootstrap(db interface {
	Exec(string, ...any) (sql.Result, error)
}) error {
	for _, statement := range []string{
		`CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS login_tx (id TEXT PRIMARY KEY, value TEXT NOT NULL, created INTEGER NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, credentials TEXT NOT NULL, created INTEGER NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, context TEXT NOT NULL DEFAULT '', tone TEXT NOT NULL DEFAULT '', audience TEXT NOT NULL DEFAULT '', source_lang TEXT NOT NULL, target_lang TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS members (project_id TEXT NOT NULL, email TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', role TEXT NOT NULL CHECK(role IN ('editor','reader')), PRIMARY KEY(project_id,email), FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE)`,
		`CREATE TABLE IF NOT EXISTS collaborators (email TEXT PRIMARY KEY, subject TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', last_access INTEGER NOT NULL DEFAULT 0)`,
		`CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, format TEXT NOT NULL, mode TEXT NOT NULL, source_file TEXT NOT NULL, target_file TEXT NOT NULL DEFAULT '', blocks TEXT NOT NULL DEFAULT '[]', warnings TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'importing', created INTEGER NOT NULL, FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE)`,
		`CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, document_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', progress INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', options TEXT NOT NULL DEFAULT '{}', created INTEGER NOT NULL, updated INTEGER NOT NULL, FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE, FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE)`,
		`CREATE INDEX IF NOT EXISTS jobs_by_document ON jobs(document_id,created DESC)`,
		`CREATE TABLE IF NOT EXISTS job_activity (job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, section_title TEXT NOT NULL, thinking INTEGER, started INTEGER NOT NULL, segment INTEGER NOT NULL DEFAULT 0, segment_started INTEGER NOT NULL DEFAULT 0, phase TEXT NOT NULL DEFAULT '', preview TEXT NOT NULL DEFAULT '', completed_seconds REAL NOT NULL DEFAULT 0)`,
		`CREATE TRIGGER IF NOT EXISTS clear_job_preview AFTER UPDATE OF status ON jobs WHEN NEW.status != 'running' BEGIN UPDATE job_activity SET segment=0,segment_started=0,phase='',preview='' WHERE job_id=NEW.id; END`,
		`CREATE TABLE IF NOT EXISTS changes (id INTEGER PRIMARY KEY AUTOINCREMENT, document_id TEXT NOT NULL, block_id TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, before_text TEXT NOT NULL, after_text TEXT NOT NULL, created INTEGER NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS glossaries (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_subject TEXT NOT NULL, created INTEGER NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS glossary_terms (id TEXT PRIMARY KEY, glossary_id TEXT NOT NULL, source TEXT NOT NULL, target TEXT NOT NULL, alternatives TEXT NOT NULL DEFAULT '[]', mode TEXT NOT NULL DEFAULT 'translate', FOREIGN KEY(glossary_id) REFERENCES glossaries(id) ON DELETE CASCADE)`,
		`CREATE TABLE IF NOT EXISTS project_glossaries (project_id TEXT NOT NULL, glossary_id TEXT NOT NULL, PRIMARY KEY(project_id,glossary_id), FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE, FOREIGN KEY(glossary_id) REFERENCES glossaries(id) ON DELETE CASCADE)`,
		`CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_subject TEXT NOT NULL, created INTEGER NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS project_memories (project_id TEXT NOT NULL, memory_id TEXT NOT NULL, PRIMARY KEY(project_id,memory_id), FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE, FOREIGN KEY(memory_id) REFERENCES memories(id) ON DELETE CASCADE)`,
		`CREATE TABLE IF NOT EXISTS memory_entries (id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, source_lang TEXT NOT NULL, target_lang TEXT NOT NULL, source_hash TEXT NOT NULL, source TEXT NOT NULL, target TEXT NOT NULL, origin_document TEXT NOT NULL, created INTEGER NOT NULL, FOREIGN KEY(memory_id) REFERENCES memories(id) ON DELETE CASCADE)`,
		`CREATE INDEX IF NOT EXISTS memory_lookup ON memory_entries(memory_id,source_lang,target_lang,source_hash)`,
		`CREATE TABLE IF NOT EXISTS exports (id TEXT PRIMARY KEY, document_id TEXT NOT NULL, format TEXT NOT NULL, path TEXT NOT NULL, created INTEGER NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS job_effects(job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE, block_id TEXT NOT NULL, before_state TEXT NOT NULL, after_state TEXT NOT NULL, change_id INTEGER NOT NULL, undone INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(job_id,block_id))`,
		`CREATE INDEX IF NOT EXISTS job_effects_by_change ON job_effects(change_id)`,
		`CREATE INDEX IF NOT EXISTS changes_by_block ON changes(document_id,block_id,id)`,
		trashSchema,
	} {
		if _, err := db.Exec(statement); err != nil {
			return fmt.Errorf("database setup: %w", err)
		}
	}
	return nil
}
