Feature: Project and thread side by side
  A project's conversation stays on the left while one of its threads is open and usable in the panel
  on the right. The simulated agent keeps running until it is stopped, so both sides can be busy at once.

  Background:
    Given an isolated project "Billing" that started the threads "Migrate invoices" and "Fix webhooks"

  Scenario: A thread opens from the list, and Back returns to it
    When I open "Migrate invoices" from the project's thread list
    Then the panel shows the thread "Migrate invoices" beside the conversation of "Billing"
    When I go back to the project's threads
    Then the panel lists the threads "Migrate invoices" and "Fix webhooks"
    And the row of "Migrate invoices" has the focus

  Scenario: A thread opens from the message that started it, and from there as a full page
    When I open "Fix webhooks" from the project's messages
    Then the panel shows the thread "Fix webhooks" beside the conversation of "Billing"
    When I open the panel's thread as a full page
    Then the thread "Fix webhooks" fills the page
    When I go back in history
    Then the panel shows the thread "Fix webhooks" beside the conversation of "Billing"

  Scenario: I answer an approval in the panel while the project is running, and stop only that thread
    When I send "Plan the migration" to the project
    Then the project is running
    When I open "Migrate invoices" from the project's thread list
    And I send "/mock-approvals" to the panel's thread
    Then the panel's thread asks for an approval
    When I allow the request in the panel
    Then the panel's thread asks for the next approval
    When I press stop in the panel's thread with the keyboard
    Then the panel's thread is not running
    And the project is running

  Scenario: Each side keeps its own draft
    When I open "Migrate invoices" from the project's thread list
    And I type "for the thread" in the panel's thread
    And I type "for the project" in the project
    Then the drafts are "for the project" in the project and "for the thread" in the panel

  Scenario: The panel's thread opens its changes as a tab that names it, and the shortcut closes it
    When I open "Migrate invoices" from the project's thread list
    And I open the panel tab "Changes" of the thread
    Then the panel has the tab "Changes of Migrate invoices"
    When I press "Control+w" in the panel
    Then the panel has no tab "Changes of Migrate invoices"
    And the panel shows the thread "Migrate invoices" beside the conversation of "Billing"
    When I press "Control+w" in the panel
    Then the panel lists the threads "Migrate invoices" and "Fix webhooks"

  Scenario: The panel keeps one width when a thread opens, after a restart and back at the list
    When I widen the panel with the keyboard
    And I open "Migrate invoices" from the project's thread list
    Then the panel has the width I gave it
    When the project app restarts
    Then the panel shows the thread "Migrate invoices" beside the conversation of "Billing"
    And the panel has the width I gave it
    When I go back to the project's threads
    Then the panel has the width I gave it

  Scenario: A window too narrow for two threads opens the thread as a page
    Given the project window is 1000 pixels wide
    When I open "Fix webhooks" from the project's messages
    Then the thread "Fix webhooks" fills the page

  Scenario: The Threads command shows the list when a thread is open
    When I open "Migrate invoices" from the project's thread list
    And I run the command "Show project threads" from the palette
    Then the panel lists the threads "Migrate invoices" and "Fix webhooks"

  Scenario: The split button brings back the thread of a hidden panel
    When I open "Migrate invoices" from the project's thread list
    And I hide the panel
    And I press the split button
    Then the panel shows the thread "Migrate invoices" beside the conversation of "Billing"

  Scenario: The open thread outlasts a window too narrow for it
    When I open "Migrate invoices" from the project's thread list
    And the project window is 1000 pixels wide
    And I select the Threads tab of the panel over the page
    And the project window is 1440 pixels wide
    Then the panel shows the thread "Migrate invoices" beside the conversation of "Billing"

  Scenario: Swapping a thread with the project beside it keeps both on screen
    When I pin the project's tab
    And the project window is 1000 pixels wide
    And I open "Fix webhooks" from the project's messages
    And the project window is 1440 pixels wide
    And I open the project to the side
    And I swap the two sides
    Then the panel shows the thread "Fix webhooks" beside the conversation of "Billing"

  Scenario: I answer the thread from its changes, and Stop there leaves the project running
    When I send "Plan the migration" to the project
    And I open "Migrate invoices" from the project's thread list
    And I open the panel tab "Changes" of the thread
    And I send "/mock-approvals" to the panel's thread
    Then the panel's thread asks for an approval
    When I allow the request in the panel
    Then the panel's thread asks for the next approval
    And the panel has the tab "Changes of Migrate invoices"
    When I press stop in the panel's thread with the keyboard
    Then the panel's thread is not running
    And the project is running

  Scenario: A project in its own window opens a thread of its panel in another window
    When I open "Migrate invoices" from the project's thread list
    And I move the project to its own window
    And I open "Migrate invoices" from the messages in that window
    Then "Migrate invoices" has a window of its own
