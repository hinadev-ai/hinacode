Feature: File preview tabs
  Browsing files reuses one preview tab, files you keep stay open beside it,
  and a closed tab comes back with a shortcut.

  Scenario: Browsing replaces the preview tab, and a double click keeps a file
    Given a project "fx" for my repository
    And the file "alpha.txt" contains "first file" in my repository
    And the file "bravo.txt" contains "second file" in my repository
    And the file "charlie.txt" contains "third file" in my repository
    When I start a new thread in "fx"
    And I open Files in the activity bar
    And I click "alpha.txt" in the file tree
    Then the file tabs read "alpha.txt (preview)"
    When I click "bravo.txt" in the file tree
    Then the file tabs read "bravo.txt (preview)"
    When I double-click "bravo.txt" in the file tree
    And I click "charlie.txt" in the file tree
    Then the file tabs read "bravo.txt, charlie.txt (preview)"
    And the file viewer shows "charlie.txt" with "third file"

  Scenario: Closing the shown tab shows its neighbour, and the shortcut reopens it
    Given a project "fx" for my repository
    And the file "alpha.txt" contains "first file" in my repository
    And the file "bravo.txt" contains "second file" in my repository
    And the file "charlie.txt" contains "third file" in my repository
    When I start a new thread in "fx"
    And I open Files in the activity bar
    And I double-click "alpha.txt" in the file tree
    And I double-click "bravo.txt" in the file tree
    And I double-click "charlie.txt" in the file tree
    And I select the file tab "bravo.txt"
    And I close the file tab "bravo.txt"
    Then the file tabs read "alpha.txt, charlie.txt"
    And the file viewer shows "charlie.txt" with "third file"
    When I press "ControlOrMeta+Shift+T"
    Then the file tabs read "alpha.txt, charlie.txt, bravo.txt"
    And the file viewer shows "bravo.txt" with "second file"
