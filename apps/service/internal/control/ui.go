package control

import (
	"embed"
	"html/template"
	"net/http"
)

//go:embed ui
var assets embed.FS

var adminPage = template.Must(template.ParseFS(assets, "ui/index.html"))

func (s *Server) mountUI() {
	for path, mime := range map[string]string{"index.html": "text/html; charset=utf-8", "admin.js": "text/javascript; charset=utf-8", "admin.css": "text/css; charset=utf-8"} {
		route := "/admin/" + path
		if path == "index.html" {
			route = "/admin/{$}"
		}
		s.mux.HandleFunc("GET "+route, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", mime)
			w.Header().Set("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
			w.Header().Set("Referrer-Policy", "no-referrer")
			if path == "index.html" {
				if err := adminPage.Execute(w, s.dev != nil); err != nil {
					http.Error(w, "Cannot render admin page", http.StatusInternalServerError)
				}
				return
			}
			data, err := assets.ReadFile("ui/" + path)
			if err != nil {
				respond(w, nil, err)
				return
			}
			_, _ = w.Write(data)
		})
	}
}
