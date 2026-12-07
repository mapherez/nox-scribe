package app

import (
	"database/sql"
	"net/http"
	"net/mail"
	"strings"
	"time"
)

type collaborator struct {
	Email      string            `json:"email"`
	Name       string            `json:"name"`
	LastAccess int64             `json:"last_access"`
	Projects   map[string]string `json:"projects"`
}

func collaboratorEmail(input string) (string, bool) {
	email := strings.ToLower(strings.TrimSpace(input))
	address, err := mail.ParseAddress(email)
	return email, err == nil && address.Address == email && len(email) <= 254
}

func (s *server) me(w http.ResponseWriter, r *http.Request, p principal) {
	// Only a session verified by NoX Login may bind a saved contact to a subject.
	if !p.Owner {
		tx, err := s.db.BeginTx(r.Context(), nil)
		if err != nil {
			dbError(w, err)
			return
		}
		defer tx.Rollback()
		_, err = tx.Exec(`UPDATE collaborators SET subject=?,name=?,last_access=?
			WHERE subject=? OR (subject='' AND email=?)`, p.Subject, p.Name, time.Now().Unix(), p.Subject, p.Email)
		if err == nil {
			_, err = tx.Exec(`UPDATE members SET subject=? WHERE email=? AND subject='' AND
				EXISTS (SELECT 1 FROM collaborators WHERE email=? AND subject=?)`, p.Subject, p.Email, p.Email, p.Subject)
		}
		if err == nil {
			err = tx.Commit()
		}
		if err != nil {
			dbError(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, p)
}

func (s *server) listCollaborators(w http.ResponseWriter, r *http.Request, p principal) {
	query := `SELECT c.email,c.name,c.last_access,m.project_id,m.role FROM collaborators c
		LEFT JOIN members m ON m.email=c.email AND m.project_id IN (SELECT id FROM live_projects)`
	var args []any
	if !p.Owner {
		query += ` WHERE m.project_id IN (SELECT project_id FROM members WHERE subject=? OR (subject='' AND email=?))
			OR (m.project_id IS NULL AND (c.subject=? OR (c.subject='' AND c.email=?)))`
		args = []any{p.Subject, p.Email, p.Subject, p.Email}
	}
	rows, err := s.db.QueryContext(r.Context(), query+" ORDER BY c.email,m.project_id", args...)
	if err != nil {
		dbError(w, err)
		return
	}
	defer rows.Close()
	list := []collaborator{}
	for rows.Next() {
		var person collaborator
		var project, role sql.NullString
		if err = rows.Scan(&person.Email, &person.Name, &person.LastAccess, &project, &role); err != nil {
			dbError(w, err)
			return
		}
		if len(list) == 0 || list[len(list)-1].Email != person.Email {
			person.Projects = map[string]string{}
			if !p.Owner && person.Email != p.Email {
				person.LastAccess = 0
			}
			list = append(list, person)
		}
		if project.Valid {
			list[len(list)-1].Projects[project.String] = role.String
		}
	}
	if err = rows.Err(); err != nil {
		dbError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *server) addCollaborator(w http.ResponseWriter, r *http.Request, p principal) {
	if !p.Owner {
		writeError(w, 403, "Só o proprietário pode adicionar colaboradores.")
		return
	}
	var input struct {
		Email string `json:"email"`
	}
	if decode(r, &input) != nil {
		writeError(w, 400, "Indica um email válido.")
		return
	}
	email, ok := collaboratorEmail(input.Email)
	if !ok || email == s.ownerEmail {
		writeError(w, 400, "Indica o email Google de um colaborador.")
		return
	}
	result, err := s.db.ExecContext(r.Context(), "INSERT INTO collaborators(email) VALUES(?) ON CONFLICT(email) DO NOTHING", email)
	if err != nil {
		dbError(w, err)
		return
	}
	if n, _ := result.RowsAffected(); n == 0 {
		writeError(w, 409, "Este colaborador já consta da lista.")
		return
	}
	writeJSON(w, http.StatusCreated, collaborator{Email: email, Projects: map[string]string{}})
}

func (s *server) removeCollaborator(w http.ResponseWriter, r *http.Request, p principal) {
	if !p.Owner {
		writeError(w, 403, "Só o proprietário pode remover colaboradores.")
		return
	}
	email, ok := collaboratorEmail(r.PathValue("email"))
	if !ok || email == s.ownerEmail {
		writeError(w, 400, "Colaborador inválido.")
		return
	}
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		dbError(w, err)
		return
	}
	defer tx.Rollback()
	if _, err = tx.Exec("DELETE FROM members WHERE email=?", email); err == nil {
		_, err = tx.Exec("DELETE FROM collaborators WHERE email=?", email)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		dbError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
