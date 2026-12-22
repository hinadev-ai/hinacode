Feature: Pull requests page
  One page lists open pull requests across projects. Its filters and saved views stay as they were
  when the developer leaves the page and comes back.

  Scenario: The sidebar opens the page with the search field focused
    When I open the pull requests page from the sidebar
    Then the pull request search field is focused

  Scenario: Filters and saved views survive leaving the page
    When I press "ControlOrMeta+Shift+p"
    And I type "Open pull requests" into the palette
    Then the first palette result reads "Open pull requests"
    When I press "Enter"
    Then the pull requests page is open
    When I filter pull requests to "Reviewing"
    And I save the current pull request view as "Needs me"
    And I filter pull requests to "All"
    And I open settings
    And I open the pull requests page from the command palette
    Then the pull request involvement filter is "All"
    When I apply the saved pull request view "Needs me"
    Then the pull request involvement filter is "Reviewing"
