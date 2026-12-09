package app

// Trash membership is recorded separately for each deletion. Restoring a parent
// therefore preserves any independent deletions made before it.
const trashSchema = `
CREATE TABLE IF NOT EXISTS trash (
  kind TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, project_id TEXT NOT NULL,
  owner TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(kind,id)
);
CREATE TABLE IF NOT EXISTS trash_contents (
  root_kind TEXT NOT NULL, root_id TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL,
  PRIMARY KEY(root_kind,root_id,kind,id),
  FOREIGN KEY(root_kind,root_id) REFERENCES trash(kind,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS trash_lookup ON trash_contents(kind,id);
CREATE TABLE IF NOT EXISTS pending_file_removals(path TEXT PRIMARY KEY);
CREATE VIEW IF NOT EXISTS live_projects AS SELECT * FROM projects p WHERE NOT EXISTS (SELECT 1 FROM trash_contents WHERE kind='project' AND id=p.id);
CREATE VIEW IF NOT EXISTS live_documents AS SELECT rowid AS seq,* FROM documents d WHERE NOT EXISTS (SELECT 1 FROM trash_contents WHERE kind='document' AND id=d.id);
CREATE VIEW IF NOT EXISTS live_exports AS SELECT rowid AS seq,* FROM exports e WHERE NOT EXISTS (SELECT 1 FROM trash_contents WHERE kind='export' AND id=e.id);
CREATE VIEW IF NOT EXISTS live_memories AS SELECT * FROM memories m WHERE NOT EXISTS (SELECT 1 FROM trash_contents WHERE kind='memory' AND id=m.id);
CREATE VIEW IF NOT EXISTS live_entries AS SELECT * FROM memory_entries e WHERE NOT EXISTS (SELECT 1 FROM trash_contents WHERE kind='entry' AND id=e.id);
CREATE VIEW IF NOT EXISTS live_glossaries AS SELECT * FROM glossaries g WHERE NOT EXISTS (SELECT 1 FROM trash_contents WHERE kind='glossary' AND id=g.id);
CREATE TRIGGER IF NOT EXISTS require_live_project BEFORE INSERT ON documents WHEN NOT EXISTS (SELECT 1 FROM live_projects WHERE id=NEW.project_id) BEGIN SELECT RAISE(ABORT,'project unavailable'); END;
CREATE TRIGGER IF NOT EXISTS require_live_document BEFORE INSERT ON jobs WHEN NOT EXISTS (SELECT 1 FROM live_documents WHERE id=NEW.document_id) BEGIN SELECT RAISE(ABORT,'document unavailable'); END;
CREATE TRIGGER IF NOT EXISTS require_live_export_document BEFORE INSERT ON exports WHEN NOT EXISTS (SELECT 1 FROM live_documents WHERE id=NEW.document_id) BEGIN SELECT RAISE(ABORT,'document unavailable'); END;
CREATE VIEW IF NOT EXISTS trash_item_catalog(kind,id,name,project_id,owner) AS
 SELECT 'project',id,name,id,'' FROM projects UNION ALL
 SELECT 'document',id,name,project_id,'' FROM documents UNION ALL
 SELECT 'export',e.id,d.name||' · '||upper(e.format)||' · '||strftime('%Y-%m-%d %H:%M',e.created,'unixepoch')||' UTC',d.project_id,'' FROM exports e JOIN documents d ON d.id=e.document_id UNION ALL
 SELECT 'glossary',id,name,'',owner_subject FROM glossaries UNION ALL
 SELECT 'memory',id,name,'',owner_subject FROM memories UNION ALL
 SELECT 'entry',e.id,substr(e.source,1,160),'',m.owner_subject FROM memory_entries e JOIN memories m ON m.id=e.memory_id UNION ALL
 SELECT 'term',t.id,substr(t.source,1,160),'',g.owner_subject FROM glossary_terms t JOIN glossaries g ON g.id=t.glossary_id;
CREATE INDEX IF NOT EXISTS documents_by_project ON documents(project_id);
CREATE INDEX IF NOT EXISTS exports_by_document ON exports(document_id);
CREATE INDEX IF NOT EXISTS memory_entries_by_origin ON memory_entries(origin_document);
CREATE VIEW IF NOT EXISTS trash_item_edges(parent_kind,parent_id,kind,id) AS
 SELECT 'project',project_id,'document',id FROM documents UNION ALL
 SELECT 'document',document_id,'export',id FROM exports UNION ALL
 SELECT 'memory',memory_id,'entry',id FROM memory_entries UNION ALL
 SELECT 'document',e.origin_document,'entry',e.id FROM memory_entries e JOIN documents d ON d.id=e.origin_document WHERE e.memory_id='project-'||d.project_id UNION ALL
 SELECT 'project',p.id,'glossary',g.id FROM projects p JOIN glossaries g ON g.id='project-'||p.id
 WHERE NOT EXISTS(SELECT 1 FROM project_glossaries a WHERE a.glossary_id=g.id AND a.project_id<>p.id) UNION ALL
 SELECT 'project',p.id,'memory',m.id FROM projects p JOIN memories m ON m.id='project-'||p.id
 WHERE NOT EXISTS(SELECT 1 FROM project_memories a WHERE a.memory_id=m.id AND a.project_id<>p.id) UNION ALL
 SELECT 'glossary',glossary_id,'term',id FROM glossary_terms;
CREATE TRIGGER IF NOT EXISTS require_live_memory BEFORE INSERT ON memory_entries WHEN NOT EXISTS (SELECT 1 FROM live_memories WHERE id=NEW.memory_id) BEGIN SELECT RAISE(ABORT,'memory unavailable'); END;
CREATE TRIGGER IF NOT EXISTS require_live_glossary BEFORE INSERT ON glossary_terms WHEN NOT EXISTS (SELECT 1 FROM live_glossaries WHERE id=NEW.glossary_id) BEGIN SELECT RAISE(ABORT,'glossary unavailable'); END;
CREATE VIEW IF NOT EXISTS live_glossary_terms AS SELECT t.* FROM glossary_terms t JOIN live_glossaries g ON g.id=t.glossary_id
 WHERE NOT EXISTS (SELECT 1 FROM trash_contents WHERE kind='term' AND id=t.id);
`
