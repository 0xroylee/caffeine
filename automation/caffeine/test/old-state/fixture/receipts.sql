PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE deliveries(id TEXT PRIMARY KEY, body_hash TEXT NOT NULL, claimed INTEGER NOT NULL DEFAULT 0, receipt TEXT);
INSERT INTO "deliveries" VALUES('c03af448f0471aedec094be2476714ed3c7eb19670fc6f356d4d784b049eee99','ef4268eb0c667ae5003f789f97e6c84bb173f52a2d96ec7e86c268e10a195813',1,'old-receipt-1');
INSERT INTO "deliveries" VALUES('ba274a7937ee904ad3a85c1e0a3a78a2dffe4d5fe4449afd0fa031debc46eea1','ef4268eb0c667ae5003f789f97e6c84bb173f52a2d96ec7e86c268e10a195813',1,'old-receipt-2');
INSERT INTO "deliveries" VALUES('a6ba077ee8c66de7540b8278766389769cc01adefc8c965ab13d120a85155b92','01d8fbdc8dc104af6f6ee42eb568e0f5aa59b46686c2dfdab686d5f05f2a81c3',1,'old-receipt-3');
INSERT INTO "deliveries" VALUES('6699df98589c3d51438c8fb1e32dab125fb6bcd468f9905ef93fd771f0abcd00','dd727f437570229e631a6629f73188ef3dd4f7bc504df43ede56511ddd217ed5',1,'old-receipt-4');
INSERT INTO "deliveries" VALUES('28b379663eb33938200c73a578313dcc016134bcdb21253e7884c4abf643a80d','51dd43a394cb0a11582c8b6a1097954b2286db8355f32a0b037469135f9d4321',1,'old-receipt-5');
INSERT INTO "deliveries" VALUES('440d8f2e10cb9b23f07147de8641b4a3821bac3924d9c2fd29c7bee85de0aa87','684434197b3d8dde51b5a8df94e9f0ccde5351f09a6d5555d4918172f973fa4c',1,NULL);
INSERT INTO "deliveries" VALUES('b8a20cf97fb22493b9d5b0ac9b4480ab4a21a287d60faaef74379dff721b22eb','980ba8fc0a7e507e5e563110c084823e282779341a55d9e783fd47a7efcf56a4',1,'old-receipt-6');
CREATE TABLE github_early_confirmations (
    root TEXT NOT NULL, message_id TEXT NOT NULL, PRIMARY KEY(root,message_id));
CREATE TABLE github_intake (
    root TEXT PRIMARY KEY, repo TEXT NOT NULL, title TEXT NOT NULL, request TEXT NOT NULL,
    accepted TEXT, accepted_at INTEGER NOT NULL DEFAULT 0, summary_key TEXT, summary_sent INTEGER NOT NULL DEFAULT 0,
    confirmed INTEGER NOT NULL DEFAULT 0, claimed INTEGER NOT NULL DEFAULT 0, url TEXT);
INSERT INTO "github_intake" VALUES('old-running','fixture/product','Deliver the fixture request','Deliver the fixture request','The fixture request works',0,NULL,0,1,0,'https://github.com/fixture/product/issues/17');
INSERT INTO "github_intake" VALUES('old-ready','fixture/product','Deliver the reviewed request','Deliver the reviewed request','The reviewed request works',0,NULL,0,1,0,'https://github.com/fixture/product/issues/18');
CREATE TABLE grill_board_confirmations(
      root TEXT NOT NULL, event TEXT NOT NULL, turn_id TEXT, PRIMARY KEY(root,event));
CREATE TABLE grill_threads(root TEXT PRIMARY KEY, request TEXT NOT NULL);
CREATE TABLE grill_turns(
      root TEXT NOT NULL, id TEXT NOT NULL, stamp INTEGER NOT NULL, answer TEXT,
      decision TEXT, failed INTEGER NOT NULL DEFAULT 0, sent_at INTEGER, receipt TEXT,
      PRIMARY KEY(root,id));
CREATE TABLE implementation_events (id TEXT PRIMARY KEY);
INSERT INTO "implementation_events" VALUES('old-duplicate-command');
CREATE TABLE implementation_guidance (root TEXT PRIMARY KEY, sent_at INTEGER);
INSERT INTO "implementation_guidance" VALUES('old-running',1700000000000);
INSERT INTO "implementation_guidance" VALUES('old-ready',1700000000000);
CREATE TABLE implementation_jobs (
    root TEXT PRIMARY KEY, issue_url TEXT NOT NULL, request TEXT NOT NULL, accepted TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued', run_id TEXT, pr_url TEXT, reason TEXT, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0);
INSERT INTO "implementation_jobs" VALUES('old-running','https://github.com/fixture/product/issues/17','Deliver the fixture request','The fixture request works','running','fixture-agent',NULL,NULL,0,0);
INSERT INTO "implementation_jobs" VALUES('old-ready','https://github.com/fixture/product/issues/18','Deliver the reviewed request','The reviewed request works','review-ready','ready-run','https://github.com/fixture/product/pull/18',NULL,0,0);
CREATE TABLE intake_answers (
    root TEXT NOT NULL, message_id TEXT NOT NULL, choice TEXT NOT NULL, PRIMARY KEY(root,message_id));
CREATE TABLE intake_mock_issues (
    id INTEGER PRIMARY KEY, root TEXT NOT NULL UNIQUE, choice TEXT NOT NULL);
CREATE TABLE intake_questions (
    root TEXT PRIMARY KEY, kind TEXT NOT NULL, requester TEXT NOT NULL);
INSERT INTO "intake_questions" VALUES('old-running','github','old-state-requester');
INSERT INTO "intake_questions" VALUES('old-ready','github','old-state-requester');
CREATE TABLE threads(root TEXT PRIMARY KEY, board_id TEXT NOT NULL);
INSERT INTO "threads" VALUES('old-running','2');
INSERT INTO "threads" VALUES('old-ready','4');
CREATE INDEX grill_turn_order ON grill_turns(root,stamp,id);
COMMIT;
