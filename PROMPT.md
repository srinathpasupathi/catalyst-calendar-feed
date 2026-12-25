# The prompt

Open this folder in your coding agent, fill in the last lines, and paste this:

```text
Set up this repo as a calendar feed in my Catalyst project. Read README.md and AGENTS.md first.

1. Check that Node.js is 22 or later, the Catalyst CLI is installed and I'm logged in. If not, tell me what to run and wait.
2. Run `npm run setup` and `npm test`. Stop if a test fails.
3. Show me my Catalyst projects and ask which one to use. Don't pick one for me.
4. Run `catalyst init` for that project. Keep the existing catalyst.json, functions and client folders.
5. Create the tables EventRevisions and FeedLinks from README.md, if you have a tool for it. Otherwise tell me what to click
   and wait. Check the lengths, and that revision_key, link_key and token_hash are unique.
   Remove all permissions of the App User role from both tables.
6. Copy catalyst-config.example.json to catalyst-config.json in the same folder. Fill in the name and the UID domain from
   below, and tell me that the UID domain can never change. Tell me to put a long random EDITOR_KEY there myself.
7. Show me what will be deployed and ask before you run `catalyst deploy`.
   If the project already has a web client, warn me that this will replace it.
8. Give me the commands to add an event and to create a feed link. Then fetch the feed twice, the second time with
   If-None-Match, and check for a 200 and a 304. Don't print the feed address into a file or a log.
9. Replace the link and show me that the old address gets a 404 and the new one works.
10. Tell me the page's address and how to subscribe in my calendar app. Remind me that the app decides when it looks again.

Calendar name: <write it here>
UID domain, a domain name of mine: <write it here>
```
