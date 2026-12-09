# Golden task payloads

Source: `D:\cq\work\code\openky\multica\server\cmd\xuangene\testdata\`
Copied: 2026-12-01

**These are copies. Do not hand-edit them.** They are the CLI's own testdata, so a
change there is the change to follow: copy the directory again and let the golden
tests show what moved. The hashes below are how a recopy shows up in a diff.

```
task_bind.json            7d8277ce7d099d595ee575827c06db65acbab94f4ac600342464268da3ea0d5b
task_claim.json           3e253ab9076dad056d15bc77d42a21db1d58966416e736eeec1aa746a8e6e284
task_list.json            8b2ef04eb9fab9af74e388d8e5b803f275652ffbaa2439c46adac7af6c81bd7e
task_list_detached.json   db2985875c6bb37e9ee078e4839aca8aed07875be7216d29915985be302a1c5f
task_list_offline.json    f90bf02edb4406010a8fa7b2a7e4d918923b707fba51130ad16a9ad74e23255c
task_show.json            68031e8cfe3ef3bcc85aa7c6b5c9c25266463e6aa9022d45036a5dec9df32cbe
task_show_full.json       84477601aa0ab5798df1ebc6b264e3bfe06dbea90c6930f06f888400cc108d27
task_show_min.json        bdc61268be9ef66e63bfc6ac7f719073087c5d93828b62f34cd7bd2588283f7d
task_unbound.json         2112670481e05ead27947a630738020b1e8063ec79b52be65f5b8b6a9c387832
```

`task_errors.json` is deliberately **not** copied: its six cases are being
regenerated (the conflict one has a hand-written holder). The error mapping stays
on the hand-written fixtures in `service/tasks.test.ts` until the file settles;
then it is copied and those fixtures are replaced.

Used by `panel/tasks.golden.test.ts`. `task_claim.json` and `task_bind.json` are
copied for the same reason as the rest and are not read by a test yet.

## Our own aggregate

`workspaces.json` is **not** a CLI copy: it is the shape our service builds when
it fans out one `task list` per workspace (`GET /tasks`). It is hand-written on
purpose, so there is no upstream hash to follow; keep it in sync with the
service contract in `tasks.ts` and the dual-workspace UI test.
