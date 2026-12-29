Feature: Documents
  The editor saves shortly after typing pauses, so the last words are still unsaved when the window goes away.

  Background:
    Given a project "demo" for my repository
    And the project "demo" has a thread "Plan the release"
    And an agent connected to the thread "Plan the release"
    And I open the thread "Plan the release" from the sidebar
    And the agent opens a document "Release plan" that says "Ship it."

  Scenario Outline: Text typed right before I <leave> is saved
    When I type " Last words." at the end of the document "Release plan" and <leave>
    Then the document "Release plan" says "Ship it. Last words."

    Examples:
      | leave            |
      | close the window |
      | quit the app     |
      | reload the page  |
