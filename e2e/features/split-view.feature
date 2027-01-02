Feature: Two threads side by side
  An ordinary split shows a second thread beside the one on the page. Each side scrolls and follows
  links on its own.

  Background:
    Given a split with the thread "Import invoices" on the page and "Fix webhooks" beside it

  Scenario: The wheel scrolls the transcript from anywhere over an approval
    When the thread beside asks for an approval
    And I turn the wheel up over the approval beside
    Then the transcript beside has scrolled up and stays there
    And the transcript on the page has not moved

  Scenario: A long draft scrolls before the transcript does
    When I write a draft beside that is too long for its box
    And I turn the wheel up over the draft beside
    Then the draft beside has scrolled up
    And the transcript beside has not moved

  Scenario: The scrollbar can be dragged next to the composer
    When I drag the scrollbar beside up from its bottom end
    Then the transcript beside has scrolled up and stays there

  Scenario: A thread clicked beside opens beside
    When I click the link to "Audit exports" beside
    Then the split shows "Import invoices" on the page and "Audit exports" beside it
    And the message box beside has the focus

  Scenario: A thread that is already on screen gets the focus
    When I click the link to "Import invoices" beside
    Then the split shows "Import invoices" on the page and "Fix webhooks" beside it
    And the message box on the page has the focus
    When I click the link to "Fix webhooks" on the page
    Then the split shows "Import invoices" on the page and "Fix webhooks" beside it
    And the message box beside has the focus

  Scenario: A thread clicked on the page replaces the page and keeps the split
    When I click the link to "Audit exports" on the page
    Then the split shows "Audit exports" on the page and "Fix webhooks" beside it

  Scenario: A thread clicked in its own window opens in another window
    When I move the page's thread to its own window
    And I click the link to "Audit exports" in that window
    Then "Audit exports" opens in a window of its own
    And the main window still has "Import invoices" on its page

  Scenario: A thread hidden behind the placeholder of its page opens in another window
    When I move the page's thread to its own window
    And I click the link to "Fix webhooks" in that window
    Then "Fix webhooks" opens in a window of its own
    And the main window still has "Import invoices" on its page

  Scenario: A thread clicked in a window gets the focus where the main window shows it
    When I move the page's thread to its own window
    And I open "Fix webhooks" from the sidebar
    And I click the link to "Fix webhooks" in that window
    Then the main window shows and focuses "Fix webhooks"

  Scenario: A thread hidden behind its expanded side panel comes back into view
    When I move the page's thread to its own window
    And I open "Fix webhooks" from the sidebar
    And I expand the side panel
    And I click the link to "Fix webhooks" in that window
    Then the thread "Fix webhooks" is in view on the page

  Scenario: Another thread revealed over an expanded side panel comes into view
    When I expand the side panel
    And "Audit exports" is revealed
    Then the thread "Audit exports" is in view on the page

  Scenario: A thread revealed under the open side panel comes into view
    When the window is too narrow to keep the side panel beside the page
    And I open the side panel over the page
    And "Import invoices" is revealed
    Then the thread "Import invoices" is in view on the page

  Scenario: Typing stays in the palette while a thread behind it is revealed
    When I open the command palette over the split
    And "Fix webhooks" is revealed
    And I type "audit"
    Then the command palette contains "audit"
    When I close the command palette
    Then the split shows "Import invoices" on the page and "Fix webhooks" beside it

  Scenario: Typing stays in the palette over the side panel while a thread is revealed
    When the window is too narrow to keep the side panel beside the page
    And I open the side panel over the page
    And I open the command palette over the split
    And "Import invoices" is revealed
    And I type "audit"
    Then the command palette contains "audit"
