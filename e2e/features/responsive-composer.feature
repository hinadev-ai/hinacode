Feature: Responsive composer
  Secondary panels give the conversation room at the minimum window size and enlarged text.

  Scenario: Image attachments leave room to edit and send an enlarged draft
    Given a project "demo" for my repository
    And the project "demo" has an idle responsive thread "Compose"
    When I open the thread "Compose" from the sidebar
    And I enlarge the minimum window to 200 percent
    And I paste 8 images into the message
    And I compose a long draft
    Then the message field and Send action fit inside the window
