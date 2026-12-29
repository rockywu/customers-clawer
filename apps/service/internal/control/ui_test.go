package control

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"testing"
	"time"
)

func TestAdminBrowser(t *testing.T) {
	if os.Getenv("CONTROL_BROWSER_TEST") != "1" {
		t.Skip("requires apps/app Playwright")
	}
	c := fixture(t, true)
	addPlatformLoginFixture(c)
	admin, da, _ := c.actors()
	tmp := secret()
	admin.create("设备测试", tmp)
	a, _, _ := da.login("设备测试", tmp, secret())
	a.claim(a.post("/acquisitions", input(), 200).ID, 0, 200)
	a.post("/platform-accounts/claim", platformLoginRequest{"douyin", "add", newID(), 2}, 200)
	row := accountSample(c.clock)
	row["nickname"] = `<img src=x onerror="window.injected=true">`
	a.post(syncAccountsPath, accountBatch(row), 200)
	ctx, cancel := context.WithTimeout(context.Background(), 65*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", "testdata/admin.mjs")
	raw, err := json.Marshal(fields{"url": c.http.URL, "token": c.admin, "output": os.Getenv("CONTROL_SCREENSHOTS")})
	must(t, err)
	cmd.Stdin = bytes.NewReader(raw)
	cmd.Stderr = os.Stderr
	must(t, cmd.Run())
	a.get("/me", 401)
	state := admin.get("/admin/users", 200)
	if len(state.Tasks) != 1 || state.Tasks[0].State != "stopping" || len(state.Users) != 2 || len(state.Audit) != 10 || state.Audit[0].Action != "reset" || state.Audit[0].After != 4 {
		t.Fatal("UI changes not persisted")
	}
}
