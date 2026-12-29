Feature: Notifications
  A thread the developer is not looking at pulls them back when it finishes, fails or waits on them:
  with a desktop notification while they are in another app, and a toast while they are in hinacode.

  Background:
    Given a project "demo" for my repository
    And the project "demo" has a thread "Background"
    And the project "demo" has a thread "Foreground"
    And every notification kind is turned on
    And desktop notifications are captured
    When I open the thread "Foreground" from the sidebar

  @desktop
  Scenario: Clicking a desktop notification restores the minimized window
    Given the window does not have focus
    When the agent in "Background" emits "turn_completed"
    And I minimize the notification window
    And I click the notification for "Background"
    Then the thread "Background" is open
    And the notification window is restored and focused

  Scenario: A thread that is not open shows a toast while the window has focus, and the toast opens it
    Given the window has focus
    When the agent in "Foreground" emits "turn_completed"
    And the agent in "Foreground" emits "question_requested"
    And the agent in "Background" emits "approval_requested"
    Then the only toast is for "Background" and reads "Waiting for your approval"
    And no desktop notification was shown
    When I open the toast for "Background"
    Then the thread "Background" is open

  Scenario: A kind turned off in settings stays quiet
    Given the window does not have focus
    When I open settings
    And I open the settings section "Notifications"
    And I turn off the setting "Finished turns"
    And the agent in "Background" emits "turn_completed"
    And the agent in "Background" emits "turn_failed"
    Then the only notification is for "Background" and reads "Failed: Turn interrupted"

  Scenario: A reply sent while no window is open is kept when its question is gone
    Given the app keeps running without a window
    And the window does not have focus
    When the agent in "Background" emits "question_requested"
    Then a desktop notification for "Background" was shown
    When I close every window
    And I reply "use main" to the notification for "Background"
    And I open the thread "Background" from the sidebar
    Then the composer holds "use main"
