Feature: Unseen results
  A thread that finishes or fails while the developer looks elsewhere stays marked in the sidebar
  until they open it, so a finished thread does not read like every other idle one.

  Background:
    Given a project "demo" for my repository
    And the project "demo" has a thread "Background"
    And the project "demo" has a thread "Foreground"
    When I open the thread "Foreground" from the sidebar

  Scenario: A thread that ends out of sight stays marked until it is opened
    When the agent in "Background" emits "turn_completed"
    Then the sidebar marks "Background" as "Finished, not yet opened"
    When the app restarts
    Then the sidebar marks "Background" as "Finished, not yet opened"
    When I open the thread "Background" from the sidebar
    Then the sidebar does not mark "Background"

  Scenario: The open thread is marked while the window is in the background
    Given the window does not have focus
    When the agent in "Foreground" emits "turn_completed"
    Then the sidebar marks "Foreground" as "Finished, not yet opened"
    When the window regains focus
    Then the sidebar does not mark "Foreground"
