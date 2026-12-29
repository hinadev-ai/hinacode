Feature: Built-in MCP server
  Agents running in a thread call back into hinacode through its MCP server. The credential handed
  to a run decides which thread it acts as, and what the agent links shows up in the thread's panel.

  Background:
    Given a project "demo" for my repository
    And the project "demo" has a thread "Agent"
    And I open the thread "Agent" from the sidebar
    And an agent connected to the thread "Agent"

  Scenario: review_changes reports what changed in the thread's workspace
    When the agent reviews the changes after I change "README.md" in my repository
    Then the tool result contains "+change"

  Scenario: A pull request linked by the agent shows in the panel until the user unlinks it
    When the agent links the pull request "https://github.com/hinadev-ai/hinacode/pull/1"
    Then the tool result contains "Linked https://github.com/hinadev-ai/hinacode/pull/1"
    And the pull requests panel lists "hinadev-ai/hinacode#1"
    When I unlink "hinadev-ai/hinacode#1" in the pull requests panel
    Then the pull requests panel is empty

  Scenario: A published page that navigates away while it loads is still checked
    When the agent calls "publish_artifact" with '{"title":"Leaving Page","files":[{"path":"index.html","content":"<h1>Leaving</h1><script>location.href = \'https://example.invalid/\'</script>"}]}'
    Then the tool result contains "Rendered at 400px"

  Scenario: An agent settles its own thread once unpinned, and cannot settle one the user pinned
    When I pin the thread "Agent" from its menu
    Then the open tab does not list the thread "Agent"
    When the agent calls "settle_thread" with '{}'
    Then the tool fails with "pinned"
    When I unpin the thread "Agent" from its menu
    And the agent calls "settle_thread" with '{}'
    Then the tool result contains "settles"
    And the open thread says "Sending a message reopens this thread."
