Feature: Settings
  Language, default models, keyboard shortcuts and integration secrets are chosen once and apply
  on every start.

  Scenario: The chosen language re-renders the app and applies at startup
    When I open settings
    And I choose the language "繁體中文"
    Then the settings heading reads "一般"
    And the language "zh-TW" is saved
    When the app restarts
    Then the settings heading reads "一般"

  Scenario: A default model preselects in the new thread composer
    Given a project "demo" for my repository
    And the Claude Code CLI is installed
    When I open settings
    And I open the settings section "Providers"
    And I choose the last listed default model for "Claude Code"
    Then the chosen default model is saved for "Claude Code"
    When I go back to threads
    Then the new thread composer for "demo" preselects the chosen model

  Scenario: A recorded shortcut replaces the default, after a restart too
    When I open settings
    And I record the shortcut "ControlOrMeta+Shift+k" for "Show or hide sidebar"
    Then the shortcut "Mod+Shift+[KeyK]" is stored for "Show or hide sidebar"
    When the app restarts
    And I press "ControlOrMeta+Shift+k"
    Then the sidebar is hidden
    And pressing "ControlOrMeta+b" leaves the sidebar hidden

  Scenario: A Linear API key is stored without ever being shown again, and can be cleared
    When I open settings
    And I open the settings section "Integrations"
    And I save the Linear API key "lin_api_test_not_real"
    Then the Linear API key status reads "A key is stored."
    And the secret "linear.apiKey" is stored
    When I clear the Linear API key
    Then the Linear API key status reads "No key stored."
    And the secret "linear.apiKey" is not stored
