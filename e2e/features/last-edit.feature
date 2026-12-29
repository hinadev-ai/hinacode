Feature: Last edit
  Spreadsheets and whiteboards save shortly after an edit, so the last one is still unsaved when the window goes away.

  Background:
    Given a project "demo" for my repository
    And the project "demo" has a thread "Plan the release"
    And an agent connected to the thread "Plan the release"
    And I open the thread "Plan the release" from the sidebar

  Scenario Outline: A cell edited right before I <leave> is saved
    Given the agent opens a spreadsheet "Budget" with "Draft" in its first cell
    When I replace the first cell of the spreadsheet with "Final" and <leave>
    Then the first cell of the spreadsheet "Budget" is "Final"

    Examples:
      | leave            |
      | close the window |
      | reload the page  |

  Scenario Outline: A shape moved right before I <leave> is saved
    Given the agent opens a whiteboard "Sketch" with one box
    When I move the box and <leave>
    Then the box on the whiteboard "Sketch" has moved

    Examples:
      | leave            |
      | close the window |
      | reload the page  |
