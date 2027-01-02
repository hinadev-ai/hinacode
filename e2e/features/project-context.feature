Feature: The Context tab of a project
  It holds what the project's agent works from: instructions, memory, pinned files, folders and artifacts.

  Background:
    Given a project whose thread "Write the film" made the documents "Script" and "Storyboard"
    And the project's panel shows its context

  Scenario: Text I typed in the instructions survives a click outside
    When I edit the project's instructions and type "Write plainly."
    And I click outside the dialog and press Escape
    Then the instructions still say "Write plainly." and have the focus
    When I save the instructions
    Then the instructions read "Write plainly."

  Scenario: A pinned artifact stays pinned after a reload and opens in the floating panel
    When I pin "Script" from the list of files
    And the window reloads on the project's context
    And I open the pinned "Script"
    Then "Script" floats over the page beside the thread "Write the film" as 1 of 2
