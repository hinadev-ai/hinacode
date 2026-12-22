Feature: Activity grouping
  While a turn runs, activities between assistant replies fold into inline summary rows while replies stay visible. Once the turn finishes, earlier replies and activity groups fold behind a collapsible Worked for row while the final answer stays visible.

  Background:
    Given a project "demo" for my repository
    And the project "demo" has a thread "Timed response"

  Scenario: Completed activity folds behind a collapsible Worked for row with nested reply-separated groups
    Given the thread "Timed response" has a finished response that took 485 seconds
    When I open the thread "Timed response" from the sidebar
    Then the worked-for row shows "8:05" with its activity hidden
    And the finished answer stays visible
    When I toggle the worked-for row with "Enter"
    Then the progress reply stays visible
    And the activity group shows "Ran 1 command" with its details hidden
    When I toggle the activity group with "Enter"
    Then the timed command row is visible
    When I inspect the timed command
    Then the timed command output is visible
    When I toggle the worked-for row with "Space"
    Then the worked-for row shows "8:05" with its activity hidden
    And the finished answer stays visible

  Scenario: A running turn shows inline reply-separated activity, then folds behind Worked for on completion
    Given the thread "Timed response" has a running response that took 485 seconds
    When I open the thread "Timed response" from the sidebar
    Then the running activity group shows "Running command" with its details hidden
    And the response has no worked-for row
    And the progress reply stays visible
    When I toggle the activity group with "Enter"
    Then the timed command row is visible
    When the timed response completes
    Then the worked-for row shows "8:05" with its activity hidden
    And the finished answer stays visible
    When I toggle the worked-for row with "Enter"
    Then the progress reply stays visible
    And the activity group shows "Ran 1 command" with its details hidden
