# Security policy

Security fixes target the latest stable release. Report vulnerabilities privately to support@easysendsms.com with a minimal reproduction and affected version. Do not submit credentials, actual recipient numbers, private SMS contents or raw delivery receipts in public issues.

Use dedicated REST credentials stored in GitHub Actions secrets, review the code and pin the Action to an audited full commit SHA. Rotate exposed credentials promptly. The Action does not request a GitHub token, execute a shell command, accept custom API URLs, follow redirects, or automatically retry SMS submission. Delivery receipt verification/authentication is the responsibility of the persistent receiver; matching a message ID alone does not establish authenticity.
