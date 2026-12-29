---
name: research-library
description: Help the Director edit a project dossier or explain a reusable Proof Artifact in the Hana Math research library.
---

# Write for a team returning to the problem

Start with the question a reader is trying to answer. They may remember a method without remembering the name of the project. Use a title and opening sentence they can find again.

Find the entry with `math_library` and read it before editing. A project and each of its Proof Artifacts can be archived independently. Search the archive only when the user asks to consult it. Use the full IDs returned by the library.

## Reconstruct the mathematical picture

For a project, read the original question and consult the Project Notes and relevant Objective Notes with `math_project` using dashboard_overview. Follow important claims to their evidence. What has the team learned that would change how someone approaches this problem today? Explain how the useful ideas fit together and what remains open. Choose a form that suits the work.

For a result, read all the saved root statements and check the proof's current validity. Keep the hypotheses, quantifiers and scope of the conclusion intact. If a stronger conclusion would need another assumption, say where it enters. A useful title describes what the proof establishes. The project goal can be much broader.

## Edit the entry

As the designated Director, send only the fields you want to replace. Use description for the reader's statement of the problem or result and dossier for the project's research account. For example, to describe one saved proof, call `math_library`.

```json
{
  "action": "update",
  "projectId": "project-example-001",
  "artifactId": "pa-0123456789ab",
  "title": "Uniqueness under strict convexity",
  "description": "On a convex domain, a strictly convex function has at most one minimizer. Existence remains open in this project."
}
```

Read back the entry and compare the wording with the mathematical source. If refinement has selected a new version, read that version before editing it.
