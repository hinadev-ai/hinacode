Feature: An artifact floats over the project with its thread
  Opening an artifact on a project's page shows it large, beside the live thread that made it.
  Closing it returns to the page as it was.

  Background:
    Given a project whose thread "Write the film" made the documents "Script" and "Storyboard"

  Scenario: The artifact opens beside its thread, and another card switches it
    When I open the artifact "Storyboard" from the project's panel
    Then "Storyboard" floats over the page beside the thread "Write the film" as 2 of 2
    And the card of "Storyboard" is marked as open
    When I open the card "Script" in the floating thread
    Then "Script" floats over the page beside the thread "Write the film" as 1 of 2
    And the card of "Script" is marked as open

  Scenario: Closing returns to the same draft, scroll position and focus
    Given I typed "Half a thought" in the project and scrolled up
    When I open the artifact "Storyboard" from the project's panel
    And I type "Lower voice" in the floating thread
    And I press Escape
    Then the floating panel is still open
    When I press Escape
    Then the floating panel is closed
    And the project still has the draft "Half a thought" at the same scroll position
    And the artifact "Storyboard" in the project's panel has the focus
    When I open the artifact "Storyboard" from the project's panel
    Then the floating thread has the draft "Lower voice"

  Scenario: Escape in a menu closes only the menu
    When I open the artifact "Storyboard" from the project's panel
    And I open the list of the thread's artifacts
    And I press Escape
    Then the floating panel is still open

  Scenario: I answer the thread while its artifact stays open
    When I open the artifact "Storyboard" from the project's panel
    And I send "Keep it calm" in the floating thread
    Then the floating thread is running
    When I go to the previous artifact
    Then "Script" floats over the page beside the thread "Write the film" as 1 of 2
    And the floating thread is running

  Scenario: A narrow window shows the artifact or the thread, one at a time
    Given the window is narrow
    When I open the artifact "Storyboard" from the project's panel
    Then only the artifact "Storyboard" shows
    When I show the thread
    Then only the floating thread shows

  Scenario: The thread moves from the floating panel to the side panel
    When I open the artifact "Storyboard" from the project's panel
    And I move the floating thread beside the project
    Then the floating panel is closed
    And the side panel's composer of "Write the film" has the focus
