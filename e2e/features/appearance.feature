Feature: Appearance
  System appearance follows the desktop, while an explicit theme and contrast survive a restart.

  Scenario: System follows appearance changes while the app is open
    When I open settings
    And I open appearance settings
    And I choose the theme "System"
    And the system appearance changes to "light"
    Then the app uses the "light" appearance
    And the app paints the "hina-light" theme
    When the system appearance changes to "dark"
    Then the app uses the "dark" appearance
    And the app paints the "hina-dark" theme
    When the system appearance changes to "light"
    Then the app uses the "light" appearance

  Scenario: An explicit theme and its contrast survive restart and ignore the system
    When I open settings
    And I open appearance settings
    And I choose the theme "Neutral Dark"
    Then the theme "default" is saved
    When I move the contrast slider to "Highest"
    Then text reads at higher contrast than the palette
    And the contrast 100 is saved
    When the system appearance changes to "light"
    Then the app uses the "dark" appearance
    When the app restarts
    Then the app uses the "dark" appearance
    And the theme "default" is saved
    And text reads at higher contrast than the palette
