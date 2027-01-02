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
    And the button that shows the thread reads "Thread"
    When I show the thread
    Then only the floating thread shows

  Scenario: The thread moves from the floating panel to the side panel
    When I open the artifact "Storyboard" from the project's panel
    And I move the floating thread beside the project
    Then the floating panel is closed
    And the side panel's composer of "Write the film" has the focus

  Scenario: In a narrow window another card brings back the artifact
    Given the window is narrow
    When I open the artifact "Storyboard" from the project's panel
    And I show the thread
    And I open the card "Script" in the floating thread
    Then only the artifact "Script" shows

  Scenario: Find searches the thread in the panel, also for the project's own artifact
    When I open the artifact "Plan" from the project's panel
    And I press "ControlOrMeta+f" in the project window
    Then the find bar in the floating panel has the focus
    When I press Escape
    Then the floating panel is still open

  Scenario: Renaming a thread that is open on both sides renames it in the panel
    Given "Write the film" is open beside the project
    When I open the card "Script" beside the project
    And I rename the thread from the command palette
    Then one title field is open, in the floating panel

  Scenario: The terminal shortcut moves the thread beside the project
    When I open the artifact "Storyboard" from the project's panel
    And I press "ControlOrMeta+j" in the project window
    Then the floating panel is closed
    And a terminal is open beside the project

  Scenario: The terminal shortcut shows the thread when the side panel was on another tab
    Given the project's panel shows all artifacts
    When I open the artifact "Storyboard" from the project's panel
    And I press "ControlOrMeta+j" in the project window
    Then the floating panel is closed
    And a terminal is open beside the project

  Scenario: The terminal shortcut keeps a terminal that was open under the panel
    Given "Write the film" is open beside the project
    And I press "ControlOrMeta+j" in the project window
    And a terminal is open beside the project
    When I open the card "Script" beside the project
    And I press "ControlOrMeta+j" in the project window
    Then the floating panel is closed
    And a terminal is open beside the project
    And that terminal has the focus

  Scenario: A command for a thread that is hidden in a narrow window shows it
    Given the window is narrow
    When I open the artifact "Storyboard" from the project's panel
    And I rename the thread from the command palette
    Then only the floating thread shows
    And one title field is open, in the floating panel

  Scenario: The model shortcut shows the hidden thread and its models
    Given the window is narrow
    When I open the artifact "Storyboard" from the project's panel
    And I press the model shortcut
    Then only the floating thread shows
    And the list of models is open

  Scenario: A view opened from a narrow panel is the one on the thread's page
    Given "Write the film" is open beside the project
    And the window is narrow
    When I open the artifact "Script" from the project's panel
    And I press "ControlOrMeta+Shift+d" in the project window
    Then the floating panel is closed
    And the thread's page shows its changes

  Scenario: An archived thread can be reopened from the panel
    Given the thread "Write the film" is archived
    When I open the mention of "Script" in the project
    Then the floating thread offers to reopen it

  Scenario: The same artifact opens in the side panel after the thread became the page
    Given the window is narrow
    When I open the artifact "Storyboard" from the project's panel
    And I show the thread
    And I open the floating thread as a full page
    Then no side panel covers the page
    When I open the card "Storyboard" on the thread's page
    Then the side panel shows the document "Storyboard"

  Scenario: Deleting the open artifact shows the next one, and the last one closes the panel
    When I open the artifact "Storyboard" from the project's panel
    And I delete the open artifact
    Then the floating panel shows "Script"
    When I delete the open artifact
    Then the floating panel is closed

  Scenario: An artifact whose thread is gone still opens, and leaves the project's draft alone
    Given I typed "Half a thought" in the project
    When I open the mention of "Early notes" in the project
    Then the floating panel shows "Early notes" and says that its thread is gone
    And the open document offers no way to ask the agent
    When I press Escape
    Then the floating panel is closed
    And the project's draft is still "Half a thought"

  Scenario: Asking the agent shows the hidden thread and puts the focus in its composer
    When I open the artifact "Storyboard" from the project's panel
    And I hide the thread
    And I ask the agent about the open document
    Then the composer of the floating thread has the focus and a draft about "Storyboard"

  Scenario: Asking the agent in a narrow window shows the thread
    Given the window is narrow
    When I open the artifact "Storyboard" from the project's panel
    And I ask the agent about the open document
    Then only the floating thread shows
    And the composer of the floating thread has the focus and a draft about "Storyboard"

  Scenario: Find does not open under the panel when the artifact's thread is gone
    When I open the mention of "Early notes" in the project
    And I press "ControlOrMeta+f" in the project window
    And I press Escape
    Then the floating panel is closed
    And the project has no find bar

  Scenario: The terminal shortcut opens the project's terminal when the artifact's thread is gone
    When I open the mention of "Early notes" in the project
    And I press "ControlOrMeta+j" in the project window
    Then the floating panel is closed
    And the project's own terminal is open
