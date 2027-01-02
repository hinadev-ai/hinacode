Feature: Quit
  A server an agent started in the background has no window to close, so quitting stops it.

  Scenario: Quitting stops the server an agent left running, and not the one I started
    Given a project "demo" for my repository
    And the project "demo" has a thread "Server"
    And a server starts listening from my repository
    When an agent leaves a server running in the thread "Server"
    And the app restarts
    Then the server the agent left running has exited
    And the server from my repository is still running
