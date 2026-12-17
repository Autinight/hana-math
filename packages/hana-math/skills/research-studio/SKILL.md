---
name: research-studio
description: Help a user start or manage a Hana Math research project, assess progress or change research strategy.
---

# Locate the question behind the request

If the user asks about an existing result, a project record or report may answer the question without creating another project. A short investigation and a persistent project have different lifetimes. Use the form of work the user asked for.

Keep the original question intact. For example, “prove the estimate for all radii” and “test the unit radius” are different objectives. A user’s suggestion to try the second case can guide an ongoing project while the original target stays in force.

Use your existing project permissions. Legacy projects keep their original staffing rules. Only Austin using the trusted management interface or the verified Director can add researchers to a project’s private roster. Ordinary assistants cannot add anyone, even when they created the project.

The verified Director can create, check, update or retire a private researcher with `math_researcher`. Use the revision from check for updates and retirement. Creation grants no project access. Retirement removes all project access.

The verified Director can receive Austin’s verbal authorization. Before the first start, a private project needs both a saved roster (exact Roman names or an explicit empty list) and a positive integer Capacity. A child project can use only the researchers explicitly selected from the parent’s authorized roster. Parent and children share one point limit.

A separate Goal start requires the user’s authorization. Saving the roster is not permission to start. Do not ask again for a roster, Capacity or start decision the user has already made clear. Main assigns work only to authorized researchers. A request to change strategy alone leaves existing assignments intact.

## Independent examples on synthetic data

When only the subject is known, a small directory view can disambiguate projects. Use `math_project`.

```json
{
  "action": "list",
  "query": "Synthetic",
  "fields": [
    "projectId",
    "title",
    "state"
  ],
  "limit": 5
}
```

When the full project ID is known, inspect it directly with `math_project`.

```json
{
  "action": "status",
  "projectId": "project-example-001"
}
```

When reading a result directory, keep pages from one observation together. Inspect the full statement before claiming that a result applies.

For a different question, suppose the user requested a new workspace with scheduling deferred. This illustrative write uses `math_project`.

```json
{
  "action": "create",
  "problem": "For every integer $n \\geq 1$, prove that the sum of the first $n$ odd positive integers is $n^2$.",
  "startGoal": false
}
```

If the user expressly wants the existing project to concentrate on its strongest route, a strategy change is enough. This is a write to `math_project`.

```json
{
  "action": "set_research_mode",
  "projectId": "project-example-001",
  "researchMode": "focused"
}
```

A useful progress reply gives the scope of the strongest verified result, the part of the original problem still open and any practical obstacle. Distinguish a saved strategy from evidence that Main has changed direction. Use the user’s language and TeX for new mathematical notation.
