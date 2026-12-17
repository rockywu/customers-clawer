package control

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestLeadArchive(t *testing.T) {
	c := fixture(t, true)
	admin, da, db := c.actors()
	tmp, pw := secret(), secret()
	admin.create("archive-test", tmp)
	a, _, _ := da.login("archive-test", tmp, pw)
	other, _, _ := db.login("archive-test", pw, "")
	id := a.post("/acquisitions", input(), 200).ID
	rec := a.claim(id, 0, 200)
	path := "/acquisitions/" + id + "/leads"
	v := Lead{Subject: "customer", Name: "测试", Profile: "https://www.douyin.com/user/customer", Source: "https://www.douyin.com/video/123", CommentID: "comment", Comment: strings.Repeat("课程", 800), Detail: LeadDetail{Title: "入门", Score: 2, Demand: "咨询", Reason: "想了解内容", Channel: "comment_reply", Draft: "学什么方向？", Delivery: "draft"}}
	batch := LeadBatch{rec.Attempt, "培训", []Lead{v}}
	da.post(path, batch, 401)
	other.post(path, batch, 404)
	a.post(path, batch, 200)
	a.post(path, batch, 200)
	rowURL := path + "/" + digest([]byte(v.Subject))
	status, raw, err := a.send("GET", rowURL, nil)
	must(t, err)
	var out archivedLead
	must(t, json.Unmarshal(raw, &out))
	if status != 200 || out.Lead != v || out.Entry != batch.Entry || out.Attempt != rec.Attempt {
		t.Fatal("archive mismatch")
	}
	other.get(rowURL, 404)
	batch.Leads[0].Comment = "覆盖"
	a.post(path, batch, 409)
	batch.Leads[0].Source = "https://www.douyin.com.invalid/"
	a.post(path, batch, 400)
	admin.create("different-user", tmp)
	stranger, _, _ := da.login("different-user", tmp, secret())
	stranger.get(rowURL, 404)
	stranger.post(path, batch, 404)
}
