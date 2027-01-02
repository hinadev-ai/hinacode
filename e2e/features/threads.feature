Feature: Threads
  A thread is one agent conversation inside a project. The sidebar groups threads under their
  project and lets the user filter, reorder, rename, archive and delete them.

  Background:
    Given a project "demo" for my repository

  Scenario: Start a chat without picking a project
    When I start a chat from the sidebar
    Then a new chat is open with the composer focused
    When I type "Plan the weekend" into the composer
    Then the Chats section lists "Plan the weekend"
    When I discard the unsent thread "Plan the weekend"
    Then the sidebar does not list the thread "Plan the weekend"

  Scenario: An empty draft stays out of the sidebar, and one with content is listed, after a restart too, until it is emptied
    When I start a new thread in "demo"
    Then the sidebar does not list the open draft
    When I type "a second thought" into the composer
    Then the sidebar lists the unsent thread "a second thought"
    When the app restarts
    Then the sidebar lists the unsent thread "a second thought"
    When I discard the unsent thread "a second thought"
    Then the sidebar does not list the open draft

  Scenario: A restart reopens the thread you were on
    Given the project "demo" has a thread "Fix login redirect"
    And the project "demo" has a thread "Add palette"
    When I open the thread "Add palette" from the sidebar
    And the app restarts
    Then the thread "Add palette" is open

  Scenario: A restart on a page that no longer exists opens Home
    Given the last page I was on no longer exists
    When the app restarts
    Then Home is open

  Scenario: A thread moves within its project by keyboard and the order is saved
    Given the project "demo" has a thread "One"
    And the project "demo" has a thread "Two"
    When I move the thread "Two" up with the keyboard
    Then the sidebar lists the threads "Two, One" in that order
    When the app restarts
    Then the sidebar lists the threads "Two, One" in that order

  Scenario: An archived thread moves under Archived and can be brought back
    Given the project "demo" has a thread "Done"
    When I archive the thread "Done" from its menu
    Then the sidebar does not list the thread "Done"
    And the thread "Done" is stored as "archived"
    When I open the sidebar tab "Inbox"
    And I expand the Archived threads
    Then the sidebar lists the thread "Done"
    When I unarchive the thread "Done"
    And I open the sidebar tab "Threads"
    Then the sidebar lists the thread "Done"
    And the thread "Done" is stored as "idle"

  Scenario: A settled thread stays idle, keeps its place under Settled, and comes back with Undo
    Given the project "demo" has a thread "Oops"
    When I open the sidebar tab "Inbox"
    And I settle the thread "Oops" from its row
    Then the sidebar does not list the thread "Oops"
    And the thread "Oops" is stored as "idle"
    When I expand the Settled threads
    Then the sidebar lists the thread "Oops"
    When I undo from the toast
    Then the sidebar lists the thread "Oops"
    And the thread "Oops" is stored as "idle"

  Scenario: A pinned thread moves above the tabs, after a restart too, until it is unpinned
    Given the project "demo" has a thread "Keep"
    And the project "demo" has a thread "Other"
    When I pin the thread "Keep" from its menu
    Then the pinned threads are "Keep"
    And the open tab does not list the thread "Keep"
    When the app restarts
    Then the pinned threads are "Keep"
    When I unpin the thread "Keep" from its menu
    Then no thread is pinned
    And the open tab lists the threads "Keep, Other" in that order

  Scenario: A thread snoozed until a typed time waits under Snoozed, after a restart too, until it is unsnoozed
    Given the project "demo" has a thread "Later"
    And I open the sidebar tab "Inbox"
    When I snooze the thread "Later" until "monday 8:00" from its menu
    Then the snoozed threads are "Later"
    When the app restarts
    Then the snoozed threads are "Later"
    When I unsnooze the thread "Later" from its menu
    Then no thread is snoozed
    And the open tab lists the thread "Later"

  @desktop
  Scenario: A thread's ID is copied from its row menu, to point another agent at it
    Given the project "demo" has a thread "Handoff"
    When I copy the ID of the thread "Handoff" from its menu
    Then the clipboard holds the ID of the thread "Handoff"

  Scenario: A thread is deleted after confirmation
    Given the project "demo" has a thread "Gone"
    When I delete the thread "Gone" from its menu
    Then the thread "Gone" no longer exists
