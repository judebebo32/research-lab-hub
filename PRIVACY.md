# Privacy & Data Security Statement

**Research Lab Hub** · Last updated: November 23, 2026

Research Lab Hub is a free platform where professors manage their research labs (protocols, inventory, lab activity) and keep a private tenure & promotion record. This statement explains what data the platform holds, who can see it, how it's protected, and how you stay in control of it.

The platform is operated by **Jude Okolie** (the "operator"). Questions or concerns: **judebebo32@gmail.com**.

## Our core commitments

1. **Your lab's data belongs to your lab.** Only people your lab invites can see it, according to the roles your lab sets.
2. **The operator does not look at lab data.** The platform admin tools show only what's needed to approve and run labs (listed below). There is no feature for the operator, or anyone outside your lab, to open your protocols, inventory, files, activity or members' work, or any faculty member's tenure record.
3. **You can take your data with you, back it up and delete it at any time.**
4. **We never sell your data, show ads, or use tracking cookies.**

## What the platform stores

- **Account details:** your name and email address. Your password is handled by the sign-in service (Netlify Identity); the platform never sees or stores it.
- **Lab details:** lab name, short name, institution, department, web page, and the note sent with your lab request.
- **Content you add:** protocols (with every saved version and review comments), photos and videos, files in student folders, messages, inventory and usage logs, member roles, and tenure & promotion entries.
- **Activity records:** an activity log inside each lab (for example "edited protocol", "used 2 mL of ethanol"), last sign-in time, and usage counts (storage used, AI imports this month).

## Who can see what

| Who | What they can see |
|---|---|
| **Members of your lab** | What your lab's roles allow: students see their own work and the lab's approved protocols; admins see what the lab owner grants; the lab owner (PI) sees the whole lab. |
| **A student's folder** | That student, the lab owner (PI) and the lab's admins. Not other students, not other labs. |
| **Lab channels** (#general, #announcements and any others) | Everyone in that lab. |
| **Direct messages** | Only the two people in the conversation. The lab owner cannot read direct messages between other members, and they are not included in lab backups. |
| **Your tenure & promotion record** | Only you. Not your students, not co-admins, not other labs, and not the operator through the platform. |
| **Other labs** | Nothing from your lab. Every request is checked on the server, and labs are isolated from each other. |
| **The operator (platform admin page)** | Only: lab name, short name, institution, department and web page; the requester's name, email and note; lab owner email(s); lab status; number of active members; storage used and AI imports this month. Used only to approve labs, contact owners, manage limits and keep the service running. |

### What "the operator does not look at lab data" means in practice

The platform runs on Netlify's cloud infrastructure, and the operator's hosting account could technically reach the underlying database and file storage, as is true of any hosted service. **The operator commits not to access, view, copy or share any lab's content or tenure records**, except:

- when a lab owner asks in writing for help with a specific problem, and only as far as needed to fix it;
- when required by law (for example a court order); or
- to investigate or contain a security incident.

Where the law allows, the affected lab owner will be told about any such access.

**Need a hard technical guarantee?** The platform is open source. You can run your own private copy, which nobody else can access, from [github.com/judebebo32/research-lab-hub](https://github.com/judebebo32/research-lab-hub) in about 10 minutes.

## How your data is protected

- **Encrypted in transit:** all connections use HTTPS.
- **Encrypted at rest:** the database and file storage are encrypted by the hosting provider.
- **Server-side access control:** every request is checked against your lab membership and role. Hiding a button is never the only protection.
- **Private files:** photos, videos and student-folder files are streamed only to signed-in members who are allowed to see them; there are no public links.
- **Invitation-only labs:** people join a lab only when its owner or an authorized admin invites their email address.
- **Reviewed new labs:** new lab spaces are approved by the platform admin to keep out spam and misuse.
- **Version history:** every protocol save is kept, so changes can't silently overwrite earlier work.
- **Open and tested:** the code is public for anyone to inspect, and automated tests check that labs can't reach each other's data.

## AI import (tenure records)

If you use **AI import**, the CV or text you provide is sent to an AI model (Claude, by Anthropic) through Netlify's AI Gateway to draft entries. Netlify's documentation states the gateway does not store prompts or model outputs. The platform deletes your uploaded file once the extraction finishes and keeps only the entries you choose to save. AI import is optional.

## Backups and taking your data with you

- **Download everything, any time:** lab owners can go to **Lab settings → Download full backup** for a complete file of the lab's data (members, protocols with all versions and comments, inventory and usage, activity, file lists, and channel messages) plus their own tenure record. Faculty can also export their tenure record as CSV.
- **Automatic weekly backup to your own Google Drive:** lab owners can connect their own Google account under **Lab settings**. Photos, videos and every student-folder file are copied there too, one folder per student. The platform can only see the backup folder it creates there, and you can disconnect at any time.

## Deleting data

- **Entries:** delete individual inventory items or tenure entries at any time. Protocols can be archived. Messages can be deleted by their author (and channel messages by the lab owner or admins). Students can delete their own uploads within 24 hours; after that, the lab owner or an admin can delete them.
- **Leaving a lab:** a lab owner can mark a member as having left; their past work stays with the lab as part of its research record.
- **Delete your lab:** the lab owner can permanently delete the lab under **Lab settings**. This removes all of its protocols, files, inventory, activity and memberships from the platform immediately.
- **Delete your account:** under **My profile**. This removes your sign-in, your tenure record and your lab memberships. Work you contributed to a lab (such as protocols) stays with that lab under the name "Former member". Lab owners must delete their lab first.
- Copies may remain in the hosting provider's encrypted infrastructure backups for a limited period before they are overwritten.

## Your responsibilities

- **Check your institution's policies.** As a lab owner, you are responsible for making sure that storing your lab's data here meets your institution's rules on research data and student records.
- **Don't store regulated data.** Do not upload protected health information, identifiable human-subject data, export-controlled or classified information, passwords, or financial account numbers.
- Follow the [Code of Conduct](https://github.com/judebebo32/research-lab-hub/blob/main/CODE_OF_CONDUCT.md).

## Tenure daily logs and reports

- **Private to you:** daily logs, AI-sorted suggestions and generated reports belong to the faculty member who wrote them, like the rest of the tenure record. Lab admins, students and the platform admin cannot see them.
- **AI:** when you save a log or create a report, its text and the relevant record entries are sent to the AI model (Claude, through Netlify AI Gateway) only to produce that suggestion or report.
- **Email:** reminders and reports are emailed only to you, through the Gmail account you connected in Scheduling (or the platform's email service, if configured). You can turn reminders and automatic reports off at any time in Tenure & promotion → Settings.
- **Deleting your account** deletes your logs, reports and settings.

## Meeting scheduling

- **What is stored:** for each meeting, its title, details and time options, and for each invitee their name, email address, the times they marked, an optional note, and their time zone. People outside the lab never need an account.
- **Who sees it:** the lab owner and lab admins. Each invitee's personal link shows only that meeting and their own answers, never other invitees' names or emails. The meeting link is shown only to people on the final invite.
- **Gmail and Google Calendar (optional):** an organizer can connect their own Google account so invitations come from their Gmail and the booked meeting is sent from their Google Calendar. The app asks only for permission to send email and to manage the calendar events it creates. It cannot read the inbox or other calendar events. Each organizer connects and disconnects their own account; the connection is used only when they press Send or Book.
- **Deleting:** deleting a meeting removes everyone's answers and turns off all its links.

## Email

When the lab owner or an admin sends an announcement, it is emailed to the lab's active members. If the platform has an email service configured, the email is sent through it with the sender's address as the reply-to; otherwise the sender's own email app opens with everyone in BCC.

## Cookies

The platform uses only the cookies needed to keep you signed in. It has no advertising or analytics trackers.

## Changes to this statement

If this statement changes in a way that affects how your data is handled, lab owners will be told on the platform before the change takes effect.

## Contact

Privacy questions, data requests or security concerns: **judebebo32@gmail.com**. To report a security vulnerability, please see [SECURITY.md](https://github.com/judebebo32/research-lab-hub/blob/main/SECURITY.md).

*Research Lab Hub is provided free of charge and "as is", without warranties. This statement describes how the platform operates; it is not legal advice. Institutions with specific compliance requirements should review it with their own counsel, or run their own copy.*

## Weekly online check (tenure)

If a faculty member turns it on and enters their ORCID iD or pages to watch, the app checks once a week (Mondays, 5 AM their time, or when they press "Check now"):

- **What is sent out:** only the ORCID iD, to the public APIs of ORCID, OpenAlex and Crossref, and plain page requests to the pages they listed. No record content is sent to these services.
- **AI review:** the faculty member's own record and the public results are sent to the AI model (through Netlify AI Gateway) so that an auditor can flag mistakes and a verifier can double-check every proposal. They are not used to train models.
- **Nothing changes by itself:** results are stored as suggestions visible only to that faculty member. Entries change only when they press "Add to record", "Apply fix" or "Delete entry". Dismissed suggestions are not shown again.
- Checks and suggestions are deleted with the account.

## AI reviewer (tenure)

When a faculty member asks for a review (or leaves the monthly review on, which runs on the 1st at 6 AM their time), their own tenure record, recent daily logs, guidelines and career stage are sent to the AI model through Netlify AI Gateway. For a draft review, the report text is sent as well. The data is not used to train models. A second AI check removes any suggested edit that would add facts not already in the record. Results are visible only to that faculty member, and nothing changes until they apply an edit or save an answer. Reviews are deleted with the account.

## Lab notebooks

Each student's or lab admin's lab notebook is private to that person, the lab owner (PI) and lab admins. The PI's own notebook is private to the PI alone. Only a notebook's owner writes and signs its entries. Signed entries are locked; later corrections are added as dated addenda, and the PI or an admin can add comments and witness an entry. Photos pasted into an entry can be opened only by people who can open that notebook. Notebooks are included in the lab's backup file and in the weekly Google Drive backup, and they are removed with the lab, or with the student's account.

## Themes

Your theme choice is stored with your account so it follows you to other devices. Fonts are bundled with the app, so no font service sees your visits.
