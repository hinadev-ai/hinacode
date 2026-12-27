Feature: Interactive replies
  A reply can hold controls the developer uses while the rest of it arrives.

  Background:
    Given a project "demo" for my repository
    And the project "demo" has a thread "Stream"
    When I open the thread "Stream" from the sidebar

  Scenario: A slider moved mid-reply keeps its value and updates what follows
    Given interactive replies are on
    When the agent starts streaming in "Stream"
    And the agent appends Markdown
      """
      Change the seats to match your team.

      ```ui
      const [seats, setSeats] = useState(5)
      <slider label="Seats" min={1} max={50} value={seats} onChange={(e) => setSeats(e.target.value)} />

      """
    And I raise the "Seats" slider by 3 in the reply
    And the agent appends Markdown
      """
      <text variant="value">Total ${seats * 12}</text>
      ```
      """
    Then the reply shows "Total $96"

  Scenario: A take from the project plays, seeks and is picked from a carousel
    Given interactive replies are on
    And my repository has the example takes
    When the agent starts streaming in "Stream"
    And the agent appends Markdown
      """
      Two takes are ready.

      ```ui
      const takes = ["media/take-1.mp4", "media/take-2.webm"]
      const [index, setIndex] = useState(0)
      <carousel label="Takes" value={index} onChange={(e) => setIndex(e.target.value)}>
        {takes.map((src, i) => <video key={src} label={"Take " + (i + 1)} src={src} />)}
        <video label="Outside" src="media/outside.mp4" />
      </carousel>
      <button onClick={() => reply("Use " + takes[index])}>Use this one</button>

      """
    And I play "Take 1" and seek to 6 seconds
    And I show the next slide
    Then "Take 1" is paused
    When I play "Take 2" and seek to 6 seconds
    And the agent appends Markdown
      """
      ```

      Which one do you want?
      """
    Then "Take 2" is still past 6 seconds
    When I press "Use this one" in the reply
    Then the reply shows "Use media/take-2.webm"
    When I show the next slide
    Then the reply shows "outside the thread’s folders"

  Scenario: The confirmation of a reply that just fits scrolls clear of the composer
    Given interactive replies are on
    And my repository has the example takes
    And "Stream" already holds the example reply "takes" in a window 900 pixels tall
    When I open the thread "Stream" from the sidebar
    And I press "Use Take 1" in the reply
    Then nothing covers the button that sends the reply

  Scenario: A reply can be sent while the agent keeps writing
    Given interactive replies are on
    When I ask "Which plan?" in "Stream" and the agent starts streaming
    And the agent writes 40 lines
    And the agent appends Markdown
      """
      ```ui
      <button onClick={() => reply("Use the first plan")}>Use this plan</button>
      ```

      """
    And the agent appends Markdown
      """
      The agent goes on.

      """
    And I press "Use this plan" in the reply
    Then the reply can be sent while the agent keeps writing

  Scenario: With the setting off, a block stays a code block
    When the agent starts streaming in "Stream"
    And the agent appends Markdown
      """
      Here is the block.

      ```ui
      <text>Hello</text>
      ```

      Done.
      """
    Then the reply shows the code "<text>Hello</text>" and nothing interactive
