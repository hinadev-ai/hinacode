Feature: Routines
  A routine runs a prompt in a project on a schedule, from its webhook, or on demand. Every run
  starts a new thread and lands in the routine's run history.

  Background:
    Given a project "demo" for my repository
    And I open settings
    And I create a routine named "standup" in "demo" that runs every day at "09:30"

  Scenario: A new routine shows its schedule and next run, until it is disabled
    Then the routine "standup" runs "Every day at 9:30 AM"
    And the routine "standup" has a next run
    When I disable the routine "standup"
    Then the routine "standup" has no next run

  Scenario: Run now starts a thread
    When I run the routine "standup" now
    Then the run history of "standup" links to the thread it started

  Scenario: A run lists the routine's other runs, and the sidebar keeps only the newest
    Given the routine "standup" has the settled runs "Monday" and "Tuesday"
    When I open the sidebar tab "Inbox"
    And I expand the Settled threads
    Then the sidebar lists the thread "Tuesday"
    And the sidebar does not list the thread "Monday"
    When I open the thread "Tuesday" from the sidebar
    Then the overview lists 2 runs of "standup", with run 1 open
    When I open run 2 from the overview
    Then the overview lists 2 runs of "standup", with run 2 open

  Scenario: The card an agent leaves when it saves a routine opens the routine beside the thread
    Given the agent saved the routine "standup" in a thread "Planning"
    When I open the thread "Planning" from the sidebar
    Then the routine card of "standup" says it runs "Every day at 9:30 AM"
    When I open the routine card of "standup"
    Then the side panel shows the routine "standup" with the prompt "Reply with ping only."
    When I pause the routine from the side panel
    Then the routine card of "standup" says it runs "Paused"

  Scenario: The card a Codex agent leaves when it changes a routine follows that routine
    Given a Codex agent changed the routine "standup" in a thread "Planning"
    When I open the thread "Planning" from the sidebar
    Then the routine card of "standup" says it runs "Every day at 9:30 AM"

  Scenario: The webhook accepts the secret as a bearer token and rejects a wrong one
    When I get a new webhook secret for "standup"
    And a delivery for "standup" with the secret as a bearer token arrives
    Then the delivery is accepted
    When a delivery for "standup" with the wrong secret arrives
    Then the delivery is rejected with 401
