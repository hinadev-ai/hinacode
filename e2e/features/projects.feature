Feature: Projects
  A project is a local repository the user adds once and finds again in the sidebar on every start.

  Scenario: Adding a project through the dialog lists it in the sidebar and refuses duplicates
    When I add a project named "demo" for my repository through the dialog
    Then the sidebar lists the project "demo"
    And the project "demo" is stored with my repository path
    When I try to add another project named "dup" for my repository
    Then the add project dialog shows the error "This folder was already added."
