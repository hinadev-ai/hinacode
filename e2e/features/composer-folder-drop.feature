Feature: Folders dropped on the composer
  A folder dropped from the file manager reaches the agent as its absolute path.

  Scenario: Folders become paths while files are attached
    Given an isolated thread with a simulated agent that has a skill
    And a folder "my app's 資料" and a file "notes.txt" on this computer
    When I drop the folder and the file on the message
    Then the message holds the folder's path
    And only the file "notes.txt" is attached
    When I send the message with its skill
    Then my message shows the folder's path
