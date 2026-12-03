Feature: Repository handoffs
  Scenario: Creating a handoff assigns a number and preserves the title
    Given piped output and an existing handoff numbered 17
    When I run `gh handoff create --title "Night garden"`
    Then stdout shows "18"
    And the exit code is 0
    When I run `gh handoff view 18`
    Then stdout shows "Night garden"
    And the exit code is 0
