Feature: Skill chips in the composer
  Every skill and command in a message shows as a chip, so the developer sees what the agent
  will get. The simulated agent lists two skills and one of Claude Code's own commands, so no real
  agent turn is needed.

  Background:
    Given an isolated thread with a simulated agent that has a skill

  Scenario: A picked skill shows as a chip and starts the sent message
    When I type "/" in the message
    Then the commands list labels "/triage-issue" as "Project skill"
    And the commands list labels "/compact" as "Command"
    When I type "tri" in the message
    And I pick "/triage-issue" from the commands
    Then the message starts with the skill chip "triage-issue"
    When I type "the login test fails on CI" in the message
    And I send the message with its skill
    Then my message "/triage-issue the login test fails on CI" is in the thread
