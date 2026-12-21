export const slackManifest = (name: string) => `display_information:
  name: ${JSON.stringify(name)}
features:
  bot_user:
    display_name: ${JSON.stringify(name)}
    always_online: true
  app_home:
    messages_tab_enabled: true
    messages_tab_read_only_enabled: false
oauth_config:
  scopes:
    bot:
      - app_mentions:read
      - chat:write
      - im:history
      - im:read
      - users:read
settings:
  event_subscriptions:
    bot_events:
      - app_mention
      - message.im
  socket_mode_enabled: true
`
