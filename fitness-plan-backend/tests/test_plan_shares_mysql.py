from datetime import timedelta
from hashlib import sha256
import json
import os
from unittest import TestCase, skipUnless
from unittest.mock import patch
from uuid import UUID, uuid4

from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.api import plan_shares
from app.core.config import Settings
from app.core.security import hash_password, utc_now
from app.main import create_app
from app.models import Goal, PlanShare, User
from app.services.insights import local_date


@skipUnless(os.environ.get("FITPLAN_RUN_MYSQL_AUTH_TESTS") == "1", "Requires an isolated database")
class ShareTests(TestCase):
    def setUp(self):
        settings = Settings()
        assert settings.app_env == "test" and settings.db_name.startswith("fitplan_test_")
        self.app = create_app(settings)
        self.client = self.enterContext(TestClient(self.app, client=(f"127.82.{uuid4().int % 240}.2", 4500)))
        self.sender, self.receiver = self.account(), self.account()
        self.today = local_date(utc_now())
        self.goal_id = str(uuid4())
        self.tasks = [self.task(), self.task()]
        self.tasks[1]["prerequisites"] = [self.tasks[0]["id"]]
        events = [self.mutation(task, i*2) for i, task in enumerate(self.tasks)]
        self.events = events
        goal = {"title":"原训练目标", "description":"私密疼痛反馈", "start_date":str(self.today),
                "status":"active", "end_date":str(self.today+timedelta(days=10)),
                "availability":{"weekdays":list(range(1,8)), "start_time":"18:00", "end_time":"21:00",
                                "sessions_per_week":7, "minutes_per_session":60, "minutes_per_week":420,
                                "level":"beginner", "restrictions":"私密身体限制"}}
        saved = self.client.post("/planning/apply", headers=self.sender, json={"id":str(uuid4()),"cursor":0,
            "revision":0,"goals":[{"id":self.goal_id,"goal":goal,"status":"active","tasks":self.tasks,
                                   "eventIds":[task["id"] for task in self.tasks],
                                   "messages":[{"role":"user","content":"私密AI对话"}]}],"events":events})
        self.assertEqual(saved.status_code, 200, saved.text)

    def account(self):
        email = uuid4().hex+"@example.com"
        password = "Private-local-fixture"
        with Session(self.app.state.engine) as db:
            db.add(User(email=email, role="user", password_hash=hash_password(password)))
            db.commit()
        response = self.client.post("/auth/login", json={"email":email,"password":password})
        self.assertEqual(response.status_code, 200, response.text)
        return {"Authorization":"Bearer "+response.json()["data"]["access_token"]}

    def task(self, title="力量训练"):
        key = str(uuid4())
        return {"id":key,"phase":"私密备注阶段","group":"legs","criteria":"私密完成标准",
                "workout":{"id":key,"name":title,"startTime":"19:00","durationMin":30,
                 "items":[{"id":"squat","action":"深蹲","sets":3,"reps":8,"mode":"reps",
                           "targetSec":40,"restSec":60,"weightKg":12.5,"note":"私密动作备注"}]}}

    def mutation(self, task, offset):
        return {"key":"event:"+task["id"],"mutationId":uuid4().hex,"expectedVersion":0,
                "event":{"date":str(self.today+timedelta(days=offset)),"status":"pending",
                         "createdAt":utc_now().replace(tzinfo=plan_shares.UTC).isoformat(),"workout":task["workout"]}}

    def create(self, permission="copy", *, single=None):
        response = self.client.post("/plan-shares/create", headers=self.sender,
            json={"goal_id":self.goal_id,"title":"朋友训练计划","permission":permission,
                  "event_ids":[task["id"] for task in self.tasks] if single is None else [self.tasks[single]["id"]]})
        if single == 1:
            self.assertEqual(response.status_code, 422, response.text)
            return
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["data"]

    def copy(self, share, headers=None, **extra):
        payload = {"token":share["token"],"start":str(self.today+timedelta(days=9)),**extra}
        return self.client.post("/plan-shares/copy", headers=self.receiver if headers is None else headers, json=payload)

    def calendar(self, headers):
        response = self.client.get("/sync/changes", headers=headers)
        return response.json()["data"]["records"]

    def test_challenge_boards_use_actual_records_with_leave_and_recalculation(self):
        from concurrent.futures import ThreadPoolExecutor
        from datetime import UTC
        from time import sleep

        challenge = {"name":"双榜训练", "start_date":str(self.today), "end_date":str(self.today+timedelta(days=13)),
                     "visibility":"invite","target_metric":"volume","target":1000}
        created = self.client.post("/challenges", headers=self.sender, json=challenge)
        self.assertEqual(created.status_code, 200, created.text)
        path = "/challenges/" + created.json()["data"]["id"]

        def board(headers=self.sender):
            response = self.client.get(path, headers=headers)
            self.assertEqual(response.status_code, 200, response.text)
            return response.json()["data"]

        def record(headers, title, amount, status="done", completed=None, send=True):
            task = self.task(title)
            mutation = self.mutation(task, 0)
            mutation["event"].update(status=status,
                completedAt=(completed or utc_now()).replace(tzinfo=UTC).isoformat(),
                actuals={"squat":{"sets":3,"reps":10,"weightKg":amount}})
            if send:
                response = self.client.post("/sync/mutations", headers=headers, json=mutation)
                self.assertEqual(response.status_code, 200, response.text)
            return mutation

        self.assertEqual(self.client.get(path,headers=self.receiver).status_code,403)
        self.assertEqual(self.client.post(path+"/join",headers=self.receiver,json={}).status_code,403)
        code = board()["invite_code"]
        self.assertRegex(code, r"^[A-Z]{6}$")
        from sqlalchemy import update
        from app.challenge_tables import challenges
        legacy = "abc123def4567890"
        with Session(self.app.state.engine) as db:
            db.execute(update(challenges).where(challenges.c.id == UUID(created.json()["data"]["id"])).values(legacy_code=legacy))
            db.commit()
        self.assertEqual(self.client.post("/challenges/invite-preview",headers=self.receiver,json={"code":legacy}).status_code,200)
        self.assertEqual(self.client.get("/admin/challenges",headers=self.sender).status_code,403)
        avatar = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kR4cAAAAASUVORK5CYII="
        profile = self.client.post("/users/me/display-profile",headers=self.receiver,json={"nickname":"月下卧推","avatar":avatar})
        self.assertEqual(profile.status_code,200,profile.text)
        self.assertEqual(self.client.get("/users/me/display-profile",headers=self.sender).json()["data"]["avatar"],None)
        self.assertEqual(self.client.post("/users/me/display-profile",headers=self.receiver,
                         json={"nickname":"月下卧推","avatar":"data:image/svg+xml;base64,PHN2Zz4="}).status_code,422)
        prejoin = utc_now() - timedelta(seconds=5)
        invited = self.client.post("/challenges/invite-preview",headers=self.receiver,json={"code":code})
        self.assertEqual(invited.status_code,200,invited.text)
        self.assertNotIn("invite_code", invited.json()["data"])
        joined = self.client.post("/challenges/join",headers=self.receiver,json={"code":code})
        self.assertEqual(joined.status_code,200,joined.text)
        record(self.receiver,"加入前",90,completed=prejoin)
        record(self.receiver,"部分完成",90,status="partial")
        heavy = record(self.receiver, "重训", 40, send=False)
        with ThreadPoolExecutor(max_workers=3) as pool:
            uploads = [pool.submit(self.client.post, "/sync/mutations", headers=self.receiver, json=heavy)
                       for _ in range(2)]
            refresh = pool.submit(board)
            receipts = [future.result() for future in uploads]
            refresh.result()
        self.assertEqual([response.status_code for response in receipts], [200, 200])
        self.assertEqual(receipts[0].json()["data"], receipts[1].json()["data"])
        first = record(self.sender,"轻训一",10)
        record(self.sender,"轻训二",10)
        with ThreadPoolExecutor(max_workers=3) as pool:
            snapshots = list(pool.map(lambda _: board(), range(3)))
        for result in snapshots:
            self.assertEqual([(x["rank"],x["sessions"]) for x in result["sessions_board"]],[(1,2),(2,1)])
            self.assertEqual([(x["rank"],float(x["volume"])) for x in result["volume_board"]],[(1,1200),(2,600)])
            self.assertEqual(result["reached"],1)
            self.assertFalse(result["volume_board"][0]["self"])
            self.assertNotIn("@",str(result))
        from app.api.challenges import admin_listing
        with Session(self.app.state.engine) as db:
            cards = admin_listing(db, None, visibility="invite", columns=1).data
        card = next(item for item in cards["items"] if item["id"] == UUID(created.json()["data"]["id"]))
        self.assertEqual((card["reached"], card["members"]), (1, 2))
        self.assertIsNone(board(self.receiver)["invite_code"])
        named = next(r for r in board()["volume_board"] if r["nickname"] == "月下卧推")
        self.assertEqual(board()["avatars"][named["alias"]],avatar)
        self.assertEqual(self.client.post("/users/me/display-profile",headers=self.receiver,
                         json={"nickname":"","avatar":None}).status_code,200)
        self.assertIsNone(board()["volume_board"][0]["nickname"])
        repeat = self.client.post("/sync/mutations",headers=self.sender,json=first)
        self.assertEqual(repeat.status_code,200,repeat.text)
        self.assertEqual(board()["sessions_board"][0]["sessions"],2)

        heavy["mutationId"], heavy["expectedVersion"] = uuid4().hex, 1
        heavy["event"]["actuals"]["squat"]["weightKg"] = 30
        self.assertEqual(self.client.post("/sync/mutations",headers=self.receiver,json=heavy).status_code,200)
        self.assertEqual(board()["reached"],0)
        self.assertEqual(self.client.post(path+"/leave",headers=self.receiver,json={}).status_code,200)
        self.assertEqual(self.client.get(path,headers=self.receiver).status_code,403)
        sleep(0.02)
        record(self.receiver,"退出期间",90)
        self.assertEqual(self.client.post("/challenges/join",headers=self.receiver,json={"code":code}).status_code,200)
        self.assertEqual(board()["volume_board"][0]["sessions"],1)
        heavy["mutationId"], heavy["expectedVersion"], heavy["event"] = uuid4().hex, 2, None
        self.assertEqual(self.client.post("/sync/mutations",headers=self.receiver,json=heavy).status_code,200)
        self.assertEqual(board()["volume_board"][1]["sessions"],0)

    def test_challenge_beijing_boundaries_public_eligibility_and_ties(self):
        from datetime import UTC, datetime, time
        from app.services.insights import LOCAL_OFFSET

        start = self.today + timedelta(days=1)
        edge = datetime.combine(start,time.min) - LOCAL_OFFSET
        challenge = {"name":"北京时间边界","start_date":str(start),"end_date":str(start),
                     "visibility":"public","target_metric":"sessions","target":1}
        long = self.client.post("/challenges",headers=self.sender,
            json={**challenge,"name":"三年挑战","visibility":"invite","end_date":str(start+timedelta(days=1095))})
        self.assertEqual(long.status_code,200,long.text)
        reply = self.client.post("/challenges",headers=self.sender,json={**challenge,"score":900})
        self.assertEqual(reply.status_code,422)
        created = self.client.post("/challenges",headers=self.sender,json=challenge)
        self.assertEqual(created.status_code,200,created.text)
        path="/challenges/"+created.json()["data"]["id"]
        from sqlalchemy import update
        from app.challenge_tables import challenges
        with Session(self.app.state.engine) as db, db.begin():
            db.execute(update(challenges).where(challenges.c.id == UUID(long.json()["data"]["id"])).values(rule_version=2))
        unsupported = self.client.get("/challenges/" + long.json()["data"]["id"], headers=self.sender)
        self.assertEqual(unsupported.status_code, 409)
        self.assertEqual(unsupported.json()["error"]["code"], "challenge_rule_unsupported")
        listed=self.client.get("/challenges",headers=self.receiver).json()["data"]["public"]
        self.assertTrue(any(row["id"]==created.json()["data"]["id"] for row in listed))
        self.assertEqual(self.client.post(path+"/join",headers=self.receiver,json={}).status_code,200)
        for headers, completed in ((self.sender,edge-timedelta(microseconds=1)), (self.sender,edge),
                                   (self.receiver,edge+timedelta(days=1,microseconds=-1)), (self.receiver,edge+timedelta(days=1))):
            task=self.task()
            entry=self.mutation(task,0)
            entry["event"].update(status="done",completedAt=completed.replace(tzinfo=UTC).isoformat(),
                                  actuals={"squat":{"sets":2,"reps":10,"weightKg":0}})
            response=self.client.post("/sync/mutations",headers=headers,json=entry)
            self.assertEqual(response.status_code,200,response.text)
        with patch("app.api.challenges.utc_now",return_value=edge+timedelta(days=2)):
            response=self.client.get(path,headers=self.sender)
            self.assertEqual(response.status_code,200,response.text)
            body=response.json()["data"]
            self.assertEqual([(r["rank"],r["sessions"]) for r in body["sessions_board"]],[(1,1),(1,1)])
            self.assertEqual(body["reached"],2)
            self.assertEqual(body["rule_version"],1)
            self.assertEqual([float(r["volume"]) for r in body["volume_board"]],[0,0])
            self.assertEqual(self.client.post(path+"/join",headers=self.receiver,json={}).status_code,409)

    def test_calibration_and_guest_history_are_readable_after_workspace_replacement(self):
        task = self.task()
        mutation = self.mutation(task, 0)
        mutation["event"]["status"] = "done"
        mutation["event"]["energyCalibration"] = {"version":1,"input":"serialized-record","kcal":142.75}
        saved = self.client.post("/planning/apply",headers=self.receiver,json={
            "id":str(uuid4()),"cursor":0,"revision":0,"goals":[],"events":[mutation],
            "sections":{"localReplans":[{"id":str(uuid4()),"status":"accepted"}]}})
        self.assertEqual(saved.status_code,200,saved.text)
        self.assertEqual(self.calendar(self.receiver)[0]["event"]["energyCalibration"],
            mutation["event"]["energyCalibration"])
        sections = self.client.get("/sync/workspace", headers=self.receiver).json()["data"]
        self.assertEqual(len(sections["localReplans"]["payload"]),1)

    def test_unified_goal_phases_and_history(self):
        headers = self.receiver
        goal = {"title":"力量", "start_date":str(self.today), "end_date":str(self.today+timedelta(days=28)),
                "availability":{"weekdays":list(range(1,8)), "start_time":"18:00","end_time":"21:00",
                                "sessions_per_week":7, "minutes_per_session":60,"minutes_per_week":420,"level":"beginner"}}
        legacy = self.client.post("/goals", headers=headers, json=goal).json()["data"]["id"]
        url = "/goals/"+legacy
        stage = self.client.post(url+"/phases", headers=headers, json={"title":"原阶段"}).json()["data"]["phases"][0]
        entry = {"id":str(uuid4()), "status":"active", "goal":goal, "tasks":[], "eventIds":[], "phases":[{"key":"a","title":"新阶段"}]}
        def save(rev, **kwargs):
            response = self.client.post("/planning/apply",headers=headers,json={"id":str(uuid4()),"revision":rev,"cursor":0,
                "goals":[entry],"events":[],**kwargs})
            self.assertEqual(response.status_code,200,response.text)
        save(0)
        def phase():
            return self.client.get("/goals/"+entry["id"],headers=headers).json()["data"]["phases"]
        original = phase()[0]["id"]
        entry["phases"][0]["title"]="强化"
        save(1)
        self.assertEqual([(p["id"],p["title"]) for p in phase()],[(original,"强化")])
        task=self.task()
        task["phase"]="强化"
        day=str(self.today+timedelta(days=4))
        slot={"date":day,"minute":1140,"id":task["id"]}
        spec={"goal":{**goal,"start_date":day,"end_date":day},"tasks":[task],"preferred":[slot],"minimize_changes":True}
        solved=self.client.post("/planning/solve",headers=headers,json=spec)
        self.assertEqual(solved.json()["data"]["slots"],[slot])
        entry.update(tasks=[task],eventIds=[task["id"]])
        save(2,events=[self.mutation(task,4)],schedule=spec,slots=[slot])
        self.assertEqual(phase()[0]["tasks"][0]["training"][0]["date"],day)
        old_task=self.task()
        old_task["phase"]="原阶段"
        old={"goal_id":legacy,"phase_id":stage["id"],"task":old_task,"slot":{**slot,"id":old_task["id"]}}
        insert="/planning/history-session"
        self.assertEqual(self.client.post(insert,headers=self.sender,json=old).status_code,404)
        self.assertEqual(self.client.post(insert,headers=headers,json=old).status_code,409)
        old["slot"]["date"]=str(self.today+timedelta(days=7))
        response=self.client.post(insert,headers=headers,json=old)
        self.assertEqual(response.status_code,200,response.text)
        self.assertEqual(self.client.post(insert,headers=headers,json=old).status_code,409)
        self.assertEqual(len(self.calendar(headers)),2)
        self.assertEqual(len(self.client.get("/goals",headers=headers).json()["data"]),2)
        self.assertEqual(len(self.client.get(url,headers=headers).json()["data"]["phases"][0]["tasks"]),1)

    def test_public_preview_and_permissions(self):
        self.create(single=1)
        share = self.create("preview", single=0)
        with Session(self.app.state.engine) as db:
            row = db.get(PlanShare, UUID(share["id"]))
            self.assertEqual(row.token_hash, sha256(share["token"].encode()).digest())
        preview = self.client.post("/plan-shares/preview", json={"token":share["token"]})
        self.assertEqual(preview.status_code, 200, preview.text)
        self.assertEqual(preview.headers["cache-control"], "no-store")
        plan = preview.json()["data"]["plan"]
        self.assertEqual(len(plan["sessions"]),1)
        self.assertNotIn("priv", json.dumps(plan))
        self.assertNotIn("私密", json.dumps(plan, ensure_ascii=False))
        self.assertNotIn("origin", plan)
        self.assertEqual(self.copy(share, {}).status_code, 401)
        self.assertEqual(self.copy(share).status_code, 403)
        self.assertEqual(self.client.get("/plan-shares/manage/"+self.goal_id,headers=self.receiver).status_code,404)
        self.assertEqual(self.client.post("/plan-shares/revoke/"+share["id"], headers=self.receiver,json={}).status_code,404)
        self.assertEqual(self.client.post("/plan-shares/revoke/"+share["id"],headers=self.sender,json={}).status_code,200)
        self.assertEqual(self.client.post("/plan-shares/preview",json={"token":share["token"]}).status_code,410)

    def test_copy_same_link_again_with_new_confirmation(self):
        share = self.create()
        first_id = str(uuid4())
        first = self.copy(share, operation_id=first_id)
        self.assertEqual(first.status_code, 200, first.text)
        original = first.json()["data"]
        replay = self.copy(share, operation_id=first_id)
        self.assertTrue(replay.json()["data"]["already_copied"])
        self.assertEqual(replay.json()["data"]["goal_id"], original["goal_id"])
        later = str(self.today + timedelta(days=16))
        self.assertEqual(self.copy(share, operation_id=first_id, start=later).status_code, 409)
        self.assertEqual(self.copy(share, operation_id=str(uuid4())).status_code, 409)
        second = self.copy(share, operation_id=str(uuid4()), start=later)
        self.assertEqual(second.status_code, 200, second.text)
        self.assertFalse(second.json()["data"]["already_copied"])
        self.assertNotEqual(second.json()["data"]["goal_id"], original["goal_id"])
        self.assertEqual(len(self.calendar(self.receiver)), 4)

    def test_clone_independence_expiry_and_replay(self):
        share = self.create()
        first = self.copy(share)
        self.assertEqual(first.status_code, 200, first.text)
        copy = first.json()["data"]
        self.assertEqual(copy["count"], 2)
        self.assertNotEqual(copy["goal_id"], self.goal_id)
        with Session(self.app.state.engine) as db:
            self.assertIsNotNone(db.get(Goal, UUID(copy["goal_id"])).source_copy_id)
        second = self.copy(share).json()["data"]
        self.assertTrue(second["already_copied"])
        sources = self.calendar(self.sender)
        records = self.calendar(self.receiver)
        self.assertEqual(len(records), 2)
        self.assertFalse({e["cloudId"] for e in records} & {e["cloudId"] for e in sources})
        original = records[0]["event"]
        edited = {**original,"workout":{**original["workout"],"name":"接收者自己修改"}}
        saved = self.client.post("/sync/mutations",headers=self.receiver,json={"key":records[0]["key"],
                    "expectedVersion":records[0]["version"],"mutationId":uuid4().hex,"event":edited})
        self.assertEqual(saved.status_code,200,saved.text)
        self.assertEqual(self.calendar(self.sender),sources)
        changed_source = {**sources[0]["event"],"workout":{**sources[0]["event"]["workout"],"name":"原作者修改"}}
        saved = self.client.post("/sync/mutations",headers=self.sender,json={"key":sources[0]["key"],
                    "expectedVersion":sources[0]["version"],"mutationId":uuid4().hex,"event":changed_source})
        self.assertEqual(saved.status_code,200,saved.text)
        self.assertNotIn("原作者修改", str(self.calendar(self.receiver)))
        self.assertNotIn("原作者修改", str(self.client.post("/plan-shares/preview",json={"token":share["token"]}).json()))
        with Session(self.app.state.engine) as db:
            db.get(PlanShare,UUID(share["id"])).expires_at = utc_now()-timedelta(seconds=1)
            db.commit()
        self.assertEqual(self.copy(share).status_code,410)
        self.assertEqual(len(self.calendar(self.receiver)),2)

    def test_copy_is_atomic_and_calendar_detects_conflicts(self):
        share = self.create()
        original_mutate = plan_shares.mutate

        def fail_later(*args, **kwargs):
            if fail_later.called:
                raise HTTPException(409, "模拟第二场写入失败")
            fail_later.called = True
            return original_mutate(*args, **kwargs)

        fail_later.called = False
        with patch.object(plan_shares, "mutate", side_effect=fail_later):
            self.assertEqual(self.copy(share).status_code,409)
        self.assertEqual(self.calendar(self.receiver),[])
        self.assertNotIn("朋友训练计划",str(self.client.get("/sync/workspace",headers=self.receiver).json()))
        self.assertEqual(self.copy(share).status_code,200)
        preview = self.client.post("/plan-shares/preview",json={"token":share["token"]}).json()["data"]["plan"]
        payload = {"start":str(self.today+timedelta(days=9)),"plan":{**preview,"kind":"calendar","id":str(uuid4()),
                   "origin":str(self.today),"sessions":[{**preview["sessions"][0],"requires":[]}]}}
        clash = self.client.post("/plan-shares/calendar-copy",headers=self.receiver,json=payload)
        self.assertEqual(clash.status_code,409,clash.text)
        payload["overrides"] = {"0":{"date":str(self.today+timedelta(days=14))}}
        copied = self.client.post("/plan-shares/calendar-copy",headers=self.receiver,json=payload)
        self.assertEqual(copied.status_code,200,copied.text)
        self.assertEqual(len(self.calendar(self.receiver)),3)
        repeat = self.client.post("/plan-shares/calendar-copy",headers=self.receiver,json=payload)
        self.assertTrue(repeat.json()["data"]["already_copied"])
        self.assertEqual(len(self.calendar(self.receiver)),3)
