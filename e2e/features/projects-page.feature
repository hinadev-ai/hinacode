Feature: Projects page
  A project is one conversation that starts threads in its folders. Projects live on their own page,
  and only the pinned ones are in the sidebar.

  Background:
    Given a project "ledger" for my repository
    And a coordinator "Billing" that works in "ledger"
    And a coordinator "Release" without folders

  Scenario: The sidebar opens the page, where search finds a project by its folder
    When I open the projects page from the sidebar
    Then the projects page lists "Billing, Release"
    And the sidebar does not list the coordinator "Billing"
    When I search the projects for "ledger"
    Then the projects page lists "Billing"
    When I open the coordinator "Billing" from the page
    Then the conversation of "Billing" is open

  Scenario: The command palette opens the page
    When I press "ControlOrMeta+Shift+p"
    And I type "Open projects" into the palette
    Then the first palette result reads "Open projects"
    When I press "Enter"
    Then the projects page lists "Billing, Release"

  Scenario: A pinned project and the page stay after a restart, until it is unpinned
    When I open the projects page from the sidebar
    And I choose "Pin" for the coordinator "Release" on the page
    Then the pinned coordinators are "Release"
    When the app restarts
    Then the projects page lists "Billing, Release"
    And the pinned coordinators are "Release"
    When I choose "Unpin" for the coordinator "Release" in the sidebar
    Then the pinned coordinators are ""
    And the Projects link has the focus

  Scenario: The sidebar shows that an unpinned project needs the user
    Then no project needs me
    When the conversation of "Billing" was interrupted
    Then a project needs me
    When I open the projects page from the sidebar
    And I choose "Pin" for the coordinator "Billing" on the page
    Then no project needs me

  Scenario: The sidebar search finds a thread a project started
    Given the coordinator "Billing" started the thread "Migrate invoices" in "ledger"
    When I search the sidebar for "Migrate"
    Then the sidebar lists the thread "Migrate invoices" under the coordinator "Billing"

  Scenario: The sidebar search finds an unpinned project by its name
    When I search the sidebar for "Release"
    Then the sidebar search finds the coordinator "Release"
    When I choose "Pin" for the coordinator "Release" in the sidebar search
    Then the pinned coordinators are "Release"
    And the sidebar search has matches
    And the Projects link has the focus

  Scenario: Archiving a project found by the sidebar search keeps the focus in the sidebar
    When I search the sidebar for "Release"
    And I choose "Archive" for the coordinator "Release" in the sidebar search
    Then the sidebar does not list the coordinator "Release"
    And the Projects link has the focus

  Scenario: Next thread follows the order of the Pinned list
    When I open the projects page from the sidebar
    And I choose "Pin" for the coordinator "Release" on the page
    Then the pinned coordinators are "Release"
    When I choose "Pin" for the coordinator "Billing" on the page
    Then the pinned coordinators are "Billing, Release"
    When I open the coordinator "Release" from the page
    Then the conversation of "Release" is open
    When I press "ControlOrMeta+Shift+]"
    Then the conversation of "Billing" is open
