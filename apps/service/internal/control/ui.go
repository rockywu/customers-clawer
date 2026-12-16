package control

import (
	"embed"
	"net/http"
)

//go:embed ui
var assets embed.FS

func (s *Server) mountUI() {
	for path, mime := range map[string]string{"index.html": "text/html; charset=utf-8", "admin.js": "text/javascript; charset=utf-8", "admin.css": "text/css; charset=utf-8"} {
		route := "/admin/" + path
		if path == "index.html" {
			route = "/admin/{$}"
		}
		s.mux.HandleFunc("GET "+route, func(w http.ResponseWriter, r *http.Request) {
			data, err := assets.ReadFile("ui/" + path)
			if err != nil {
				respond(w, nil, err)
				return
			}
			w.Header().Set("Content-Type", mime)
			w.Header().Set("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
			w.Header().Set("Referrer-Policy", "no-referrer")
			_, _ = w.Write(data)
		})
	}
}
