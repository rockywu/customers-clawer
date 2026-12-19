package control

import (
	"customers-clawer/service/internal/portrait"

	"encoding/json"
	"strings"
	"testing"
	"time"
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
	if strings.Contains(string(raw), `"fit"`) {
		t.Fatal("legacy data changed")
	}
	scored := v
	scored.Subject = "scored"
	scored.Profile = "https://www.douyin.com/user/scored"
	scored.Detail.Fit = portrait.Fit{Version: 1, Object: 30, Project: 15, Action: 15, Total: 60, Minimum: 60, Evidence: "课程"}
	withScore := LeadBatch{rec.Attempt, "培训", []Lead{scored}}
	withScore.Leads[0].Detail.Fit.Evidence = "不存在"
	a.post(path, withScore, 400)
	withScore.Leads[0] = scored
	a.post(path, withScore, 200)
	a.post(path, withScore, 200)
	status, raw, err = a.send("GET", path+"/"+digest([]byte(scored.Subject)), nil)
	must(t, err)
	must(t, json.Unmarshal(raw, &out))
	if status != 200 || out.Lead != scored {
		t.Fatal("lost score")
	}

	batch.Leads[0].Comment = "覆盖"
	a.post(path, batch, 409)
	batch.Leads[0].Source = "https://www.douyin.com.invalid/"
	a.post(path, batch, 400)
	admin.create("different-user", tmp)
	stranger, _, _ := da.login("different-user", tmp, secret())
	stranger.get(rowURL, 404)
	stranger.post(path, batch, 404)
}

func TestDeletedAcquisitionRejectsClaimAndKeepsPendingArchive(t *testing.T) {
	c := fixture(t, true)
	admin, first, second := c.actors()
	tmp, pw := secret(), secret()
	admin.create("delete-test", tmp)
	a, _, _ := first.login("delete-test", tmp, pw)
	other, _, _ := second.login("delete-test", pw, "")

	id := a.post("/acquisitions", input(), 200).ID
	attempt := a.claim(id, 0, 200)
	path := "/acquisitions/" + id
	req := fields{"attemptId": attempt.Attempt}
	a.post(path+"/delete", req, 409)
	other.post(path+"/delete", req, 404)
	a.post(path+"/events", fields{"type": "interrupted", "saved": 1, "attemptId": attempt.Attempt, "seq": 1}, 200)
	a.post(path+"/delete", fields{"attemptId": newID()}, 409)
	for range 2 {
		out := a.post(path+"/delete", req, 200)
		if !out.Deleted || out.State != "interrupted" || out.Saved != 1 {
			t.Fatalf("deletion changed the execution facts: %+v", out.Status)
		}
	}
	a.claim(id, 1, 409)
	v := Lead{Subject: "customer", Name: "测试", Profile: "https://www.douyin.com/user/customer", Source: "https://www.douyin.com/video/123", CommentID: "comment", Comment: "想报名"}
	a.post(path+"/leads", LeadBatch{attempt.Attempt, "课程", []Lead{v}}, 200)
	status, raw, err := a.send("GET", path+"/leads/"+digest([]byte(v.Subject)), nil)
	must(t, err)
	var out archivedLead
	must(t, json.Unmarshal(raw, &out))
	if status != 200 || out.Lead != v || out.Entry != "课程" {
		t.Fatal("archive became unavailable after deletion")
	}

	// After a lost finish response, expiry permits blocking future claims.
	// Deletion must never serve as a receipt for physical shutdown.
	pending := a.claim(a.post("/acquisitions", input(), 200).ID, 0, 200)
	c.clock = c.clock.Add(91 * time.Second)
	pendingPath := "/acquisitions/" + pending.ID
	deleted := a.post(pendingPath+"/delete", fields{"attemptId": pending.Attempt}, 200)
	if !deleted.Deleted || deleted.State != "stopping" {
		t.Fatalf("deletion must preserve the pending stop: %+v", deleted.Status)
	}
	a.ack(pending, 200)
	a.claim(pending.ID, 0, 409)
}

func TestBlockedDraftCannotCarryMessage(t *testing.T) {
	v := Lead{Subject: "s", CommentID: "id", Source: "https://www.douyin.com/video/1", Profile: "https://www.douyin.com/user/test",
		Detail: LeadDetail{Score: 1, Demand: "需求", Reason: "原因", Delivery: "blocked"}}
	if !v.valid("douyin") {
		t.Fatal("lost blocked draft lead")
	}
	v.Detail.Draft = "blocked"
	if v.valid("douyin") {
		t.Fatal("archived forbidden draft")
	}
}
