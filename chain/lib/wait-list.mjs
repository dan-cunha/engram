// Regex structure around the in-pane park words lives in hooks/autofire-patterns.mjs.
const withPlurals = (words) => words.flatMap((w) => [w, `${w}s`]);
const withTenses = (stems) => stems.flatMap((s) => [s, `${s}s`, `${s}ed`, `${s}ing`]);

export const IN_PANE_PARK_LISTS = {
  park_verbs: [
    "push", "pushes", "pushed", "pushing",
    ...withTenses(["deploy", "redeploy", "re-deploy"]),
    "ship", "ships", "shipped", "shipping",
  ],
  park_release_verbs: ["release", "releases", "released", "releasing"],
  park_publish_verbs: ["publish", "publishes", "published", "publishing"],
  park_publish_local_objects: [
    ...withPlurals(["report", "page", "finding", "artifact", "doc", "document", "deck", "dashboard", "proposal"]), "summary", "summaries", "writeup", "write-up",
  ],
  park_send_verbs: [
    "post", "send", "publish", "upload", "submit", "share", "announce", "notify", "email", "e-mail", "message", "dm", "ping", "forward", "reply", "replies", "respond", "comment",
  ],
  park_send_objects: [
    ...withPlurals(["email", "e-mail", "message", "comment", "dm", "notification", "invite"]), "slack", "reply", "replies",
  ],
  park_post_objects: [...withPlurals(["comment", "message"]), "reply", "replies"],
  park_change_requests: [...withPlurals(["PR", "MR", "pull request", "merge request"])],
  park_external_targets: [
    "github", "gitlab", "bitbucket", "jira", "linear", "confluence", "notion", "wiki", "slack", "discord", "teams", "twitter", "reddit", ...withPlurals(["email", "e-mail"]),
  ],
  park_external_target_nouns: ["channel", "ticket", "issue", "thread", "customer", "client", "team"],
  park_remote_nouns: [
    "s3", "gcs", "ec2", "prod", "production", "staging", "remote", "cloud", "aws", "gcp", "azure", "rds", "dynamodb", "registry", "dns",
    ...withPlurals(["bucket", "cluster", "vm", "droplet", "volume", "snapshot", "backup", "database", "namespace", "stack", "queue", "topic", "secret", "credential", "account", "organization", "issue", "ticket", "channel", "workspace", "customer", "lambda", "pod", "domain", "certificate"]),
  ],
  park_destroy_verbs: ["delet", "drop", "remov", "destroy", "purg", "wip", "eras", "nuk", "truncat", "trash"],
};

export const WAITING_ACTS = [
  "a push",
  "opening/merging/closing a PR or MR",
  "a merge on the remote",
  "a deploy",
  "publishing a release",
  "sending or posting to an external service or person",
  "a deletion outside the repo or worktree",
];

export const inPaneWaitingActsText = ({ user_name: name, user_subject_pronoun: they, user_possessive_pronoun: their }) =>
  `If this Next needs ${name} (${WAITING_ACTS.join(", ")}, ` +
  `a physical or credential step only ${they} can do, or a choice in ${their} domain: taste, scope expansion, money, someone else's work, or ${their} requirements conflicting), do not run it. `;

export const HEADLESS_DENY_LIST = [
  "Bash(git push --force*)", "Bash(git push -f*)", "Bash(git push * +*)", "Bash(git push * -f*)", "Bash(git push * --force*)", "Bash(git push *--delete*)", "Bash(git push -d*)", "Bash(git push * -d*)","Bash(git reset --hard*)", "Bash(git clean*)", "Bash(brew *)", "Bash(sudo *)",
  "Bash(reboot*)", "Bash(shutdown*)", "Bash(pmset*)", "Bash(rm -rf*)",
  "Bash(torch stash*)", "Bash(torch resume*)", "Bash(engram stash*)", "Bash(engram torch stash*)", "Bash(engram torch resume*)", "Bash(engram resume*)", "Bash(dashboard stash*)", "Bash(dashboard torch stash*)", "Bash(dashboard torch resume*)", "Bash(dashboard resume*)",
  "Bash(*skills/capture/save.mjs*)",
  "Bash(claude *)", "AskUserQuestion",
];

export const PARKED_HEADING = "## Open questions (not blocking)";

export const HEADLESS_NEVER_ASK = "No human reads this session. Never ask a question.";

export const headlessWaitingActsLine = (parkedHeading) =>
  `Never do any of these: ${WAITING_ACTS.join(", ")}. Each one waits for the user: park it under the open-questions heading \`${parkedHeading}\` and keep working. The one exception: push new commits to the thread's own feature branch; that push is allowed even though it sends to a remote. Never push to main, master, or development, never force-push, and never delete a remote branch.`;

export const HEADLESS_NO_STASH_LINE = "- `chain start` is the only writer of saved torches: write the torch with the Write tool to the path the hook names. Never run `torch stash` or `torch resume`, and never run a capture skill's `save.mjs` (the memory capture script).";
