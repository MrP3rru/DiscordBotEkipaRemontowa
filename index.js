require('dotenv').config();
const express = require('express');
const { 
  Client, 
  GatewayIntentBits, 
  ActivityType, 
  EmbedBuilder, 
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits, 
  ApplicationCommandOptionType,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
  StringSelectMenuBuilder,
  ComponentType,
  Events,
  ChannelType
} = require('discord.js');
const db = require('./database');

// Zapobieganie wyłączaniu procesu przez nieobsłużone błędy
process.on('unhandledRejection', (reason, promise) => {
  console.warn('⚠️ [Ostrzeżenie] Nieobsłużone odrzucenie Promise:', reason?.message || reason);
});
process.on('uncaughtException', (error) => {
  console.error('⚠️ [Ostrzeżenie] Nieobsłużony wyjątek:', error?.message || error);
});

// --- GLOBALNE ZMIENNE STANU BOTA ---
const activeClearChannels = new Set();
let isAutoCleanEnabled = false;
let presenceRotationIndex = 0;
const WEEKLY_MILESTONE_CHANNEL_ID = process.env.WEEKLY_MILESTONE_CHANNEL_ID || '680520293734809615';
const AFK_CHANNEL_ID = process.env.AFK_CHANNEL_ID || '1459220291854274621';
const sentWeeklyMilestonesCache = new Set();
const weeklyMilestoneTimestamps = [];
const WEEKLY_MILESTONE_MAX_PER_WINDOW = 200;
const WEEKLY_MILESTONE_WINDOW_MS = 20 * 60 * 1000;
let isWeeklyMilestonesEnabled = true;

async function checkAndNotifyWeeklyMilestones(userId, guildId) {
  try {
    if (!isWeeklyMilestonesEnabled || !guildId || !userId || !WEEKLY_MILESTONE_CHANNEL_ID) return;

    const weeklyMs = await db.getUserPeriodTime(userId, guildId, 'week');
    const weeklyHours = weeklyMs / (1000 * 60 * 60);
    if (weeklyHours < 50) return;

    const { startDate } = db.getCurrentWeekRange();
    const milestones = [
      {
        hours: 100,
        color: '#9B59B6',
        title: '👑 100 GODZIN W TYM TYGODNIU!',
        buildDescription: (name) => `**${name}** dobił(a) właśnie do **100 godzin** na kanałach głosowych w tym tygodniu!`
      },
      {
        hours: 50,
        color: '#F39C12',
        title: '🔥 50 GODZIN W TYM TYGODNIU!',
        buildDescription: (name) => `**${name}** właśnie przekroczył(a) **50 godzin** na kanałach głosowych w tym tygodniu!`
      }
    ];

    const channel = await client.channels.fetch(WEEKLY_MILESTONE_CHANNEL_ID).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    const guild = channel.guild;
    const member = await guild.members.fetch(userId).catch(() => null);
    const displayName = member?.displayName || member?.user?.username || `Użytkownik ${userId}`;
    const avatarUrl = member?.displayAvatarURL({ dynamic: true }) || null;

    for (const milestone of milestones) {
      if (weeklyHours < milestone.hours) continue;
      const cacheKey = `${guildId}:${startDate}:${milestone.hours}:${userId}`;
      if (sentWeeklyMilestonesCache.has(cacheKey)) continue;

      const alreadySent = await db.hasWeeklyMilestone(userId, guildId, startDate, milestone.hours);
      if (alreadySent) {
        sentWeeklyMilestonesCache.add(cacheKey);
        continue;
      }

      const now = Date.now();
      while (weeklyMilestoneTimestamps.length > 0 && now - weeklyMilestoneTimestamps[0] > WEEKLY_MILESTONE_WINDOW_MS) {
        weeklyMilestoneTimestamps.shift();
      }
      if (weeklyMilestoneTimestamps.length >= WEEKLY_MILESTONE_MAX_PER_WINDOW) {
        console.warn('[Milestones] Bezpiecznik: osiągnięto limit 200 powiadomień na 20 minut, pomijam wysyłkę.');
        continue;
      }

      sentWeeklyMilestonesCache.add(cacheKey);
      weeklyMilestoneTimestamps.push(now);
      await db.markWeeklyMilestone(userId, guildId, startDate, milestone.hours);

      const embed = new EmbedBuilder()
        .setColor(milestone.color)
        .setTitle(milestone.title)
        .setDescription(milestone.buildDescription(displayName))
        .setFooter({ text: `Czas w tym tygodniu: ${formatDuration(weeklyMs)} • Ekipa Remontowa` })
        .setTimestamp();

      if (avatarUrl) {
        embed.setThumbnail(avatarUrl);
      }

      await channel.send({ embeds: [embed] }).catch(() => null);
    }
  } catch (err) {
    console.error('[Milestones] Błąd sprawdzania progów tygodniowych:', err.message);
  }
}

// --- SERWER EXPRESS (Utrzymanie aktywności na Render) ---
const app = express();
const PORT = process.env.PORT || 3000;

app.get('/', (req, res) => {
  res.send({ status: 'ok', message: 'Bot Ekipa Remontowa jest aktywny!', discordReady: client.isReady() });
});

app.get('/healthz', (req, res) => {
  res.status(200).send('OK');
});

app.get('/diag', (req, res) => {
  const token = process.env.DISCORD_TOKEN;
  res.send({
    status: 'ok',
    discordReady: client.isReady(),
    botUser: client.user ? client.user.tag : null,
    hasToken: !!token && token !== 'twoj_token_bota_tutaj',
    tokenPrefix: token ? `${token.substring(0, 7)}...` : null,
    hasGuildId: !!process.env.GUILD_ID && process.env.GUILD_ID !== 'twoje_guild_id_tutaj',
    guildId: process.env.GUILD_ID,
    hasCleanChannelId: !!process.env.CLEAN_CHANNEL_ID,
    hasDatabaseUrl: !!process.env.DATABASE_URL && process.env.DATABASE_URL !== 'twój_connection_string_supabase_tutaj',
    timestamp: new Date().toISOString()
  });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Serwer HTTP nasłuchuje na porcie ${PORT} (0.0.0.0)`);
});


// --- INICJALIZACJA BOTA DISCORD ---
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});
global.discordClient = client;

// Pomocnicza funkcja do formatowania czasu (ms -> tekst)
function formatDuration(ms) {
  if (!ms || ms <= 0) return '0 sek.';

  const seconds = Math.floor((ms / 1000) % 60);
  const minutes = Math.floor((ms / (1000 * 60)) % 60);
  const hours = Math.floor(ms / (1000 * 60 * 60));

  const parts = [];
  if (hours > 0) parts.push(`${hours} godz.`);
  if (minutes > 0) parts.push(`${minutes} min.`);
  if (seconds > 0 || parts.length === 0) parts.push(`${seconds} sek.`);

  return parts.join(' ');
}

// Krótkie formatowanie dużych liczb (np. 1000 -> 1k, 1250 -> 1.3k)
function formatNumberShort(num) {
  if (num < 1000) return num.toString();
  const thousands = num / 1000;
  if (num % 1000 === 0) return `${thousands}k`;
  return `${thousands.toFixed(1)}k`;
}

// Krótkie formatowanie czasu na potrzeby statusu bota
function formatDurationShort(ms) {
  if (!ms || ms <= 0) return '0m';
  const hours = Math.floor(ms / (1000 * 60 * 60));
  const minutes = Math.floor((ms / (1000 * 60)) % 60);
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${minutes}m`;
}

// Etykieta okresu
function getPeriodLabel(period) {
  if (typeof period === 'string' && period.startsWith('year:')) {
    return `📅 Rok ${period.slice(5)}`;
  }
  switch (period) {
    case 'today': return '📅 Dzisiaj';
    case 'week': return '📆 Ten tydzień';
    case 'month': return '🗓️ Ten miesiąc';
    case 'all':
    default: return '🏆 Łącznie (All-time)';
  }
}

// Funkcja aktualizująca status bota (Usunięte wiadomości) w czasie rzeczywistym
async function updatePresence() {
  try {
    const guildId = process.env.GUILD_ID;
    if (!guildId || guildId === 'twoje_guild_id_tutaj') {
      client.user.setActivity('brak konfiguracji GUILD_ID 🎙️', { type: ActivityType.Listening });
      return;
    }

    const [actionsCount, deletedCount, sentCount, settingsChangesCount] = await Promise.all([
      db.getBotActionsCount(),
      db.getDeletedMessagesCount(),
      db.getBotStat('sent_messages'),
      db.getBotStat('settings_changes')
    ]);

    const statusMessages = [
      `✅ Wykonano: ${formatNumberShort(actionsCount)}`,
      `🗑️ Usunięto: ${formatNumberShort(deletedCount)}`,
      `📨 Wysłano: ${formatNumberShort(sentCount)}`,
      `🎛️ Zmieniono ustawień: ${formatNumberShort(settingsChangesCount)}`
    ];
    const statusText = statusMessages[presenceRotationIndex % statusMessages.length];
    presenceRotationIndex += 1;

    client.user.setPresence({
      activities: [{ 
        name: statusText,
        type: ActivityType.Custom,
        state: statusText
      }],
      status: 'online',
    });

    client.user.setActivity(statusText, { type: ActivityType.Custom });
  } catch (error) {
    console.error('Błąd podczas aktualizowania obecności bota:', error.message);
  }
}

// Funkcja aktualizująca opis aplikacji "O mnie" (Topka 3)
async function updateApplicationBio() {
  try {
    const guildId = process.env.GUILD_ID;
    if (!guildId || guildId === 'twoje_guild_id_tutaj') return;

    const leaderboardData = await db.getLeaderboard(guildId, 3, 0, 'all');
    const leaderboard = leaderboardData.entries;
    
    const bioLines = ['🏆 Topka aktywności głosowej:'];
    if (leaderboard.length === 0) {
      bioLines.push('Brak danych o aktywności.');
    } else {
      for (let i = 0; i < leaderboard.length; i++) {
        const row = leaderboard[i];
        const medal = i === 0 ? '🥇' : (i === 1 ? '🥈' : '🥉');
        let name = 'Nieznany';
        
        try {
          const userObj = await client.users.fetch(row.user_id);
          name = userObj.username;
        } catch (err) {
          name = `User-${row.user_id.substring(0, 4)}`;
        }
        
        const timeFormatted = formatDurationShort(row.total_time);
        bioLines.push(`${medal} ${name} (${timeFormatted})`);
      }
    }

    const bioText = bioLines.join('\n');
    
    if (client.application) {
      await client.application.edit({ description: bioText }).catch(() => null);
    }
  } catch (error) {
    // Cicha obsługa ewentualnego rate limitu Discorda
    console.warn('Ostrzeżenie podczas aktualizowania opisu bota (O mnie):', error.message);
  }
}

// Budowanie widoku rankingu (Embed + Przyciski nawigacji)
async function buildLeaderboardView(guildId, period = 'all', page = 1) {
  const limit = 10;
  const targetPage = Math.max(1, page);
  const offset = (targetPage - 1) * limit;

  const result = await db.getLeaderboard(guildId, limit, offset, period);
  const { entries, totalCount, totalPages } = result;
  const actualPage = Math.min(targetPage, totalPages);

  const periodLabel = getPeriodLabel(period);

  const embed = new EmbedBuilder()
    .setColor('#5865F2')
    .setTitle(`🏆 Ranking aktywności na kanałach głosowych`)
    .setDescription(`**Okres:** ${periodLabel}\n\n` + (entries.length === 0 
      ? '*Brak danych o aktywności dla wybranego okresu.*'
      : entries.map((row, index) => {
          const rankNumber = offset + index + 1;
          let rankBadge = `**#${rankNumber}**`;
          if (rankNumber === 1) rankBadge = '🥇';
          else if (rankNumber === 2) rankBadge = '🥈';
          else if (rankNumber === 3) rankBadge = '🥉';

          return `${rankBadge} <@${row.user_id}> — **${formatDuration(row.total_time)}**`;
        }).join('\n\n')
    ))
    .setFooter({ 
      text: `Strona ${actualPage} z ${totalPages} • Osób: ${totalCount} • Czas liczony od 25.06.2026 • Ekipa Remontowa` 
    })
    .setTimestamp();

  // Przyciski nawigacji stron
  const prevButton = new ButtonBuilder()
    .setCustomId(`lb_prev_${period}_${actualPage}`)
    .setLabel('◀ Poprzednia')
    .setStyle(ButtonStyle.Primary)
    .setDisabled(actualPage <= 1);

  const pageIndicator = new ButtonBuilder()
    .setCustomId(`lb_info_${period}_${actualPage}`)
    .setLabel(`Strona ${actualPage} / ${totalPages}`)
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(true);

  const nextButton = new ButtonBuilder()
    .setCustomId(`lb_next_${period}_${actualPage}`)
    .setLabel('Następna ▶')
    .setStyle(ButtonStyle.Primary)
    .setDisabled(actualPage >= totalPages);

  const row = new ActionRowBuilder().addComponents(prevButton, pageIndicator, nextButton);

  return { embeds: [embed], components: [row] };
}

// Obsługa uruchomienia bota
client.once(Events.ClientReady, async () => {
  console.log(`Zalogowano jako ${client.user.tag}!`);

  // Inicjalizacja bazy danych
  await db.initDatabase();

  // Po restarcie odtwórz sesje wyłącznie dla osób faktycznie obecnych na kanale.
  const presenceGuildId = process.env.GUILD_ID;
  if (presenceGuildId) {
    const presenceGuild = await client.guilds.fetch(presenceGuildId).catch(() => null);
    if (presenceGuild) {
      const members = await presenceGuild.members.fetch().catch(() => null);
      if (members) {
        const voiceMembers = members.filter(member => !member.user.bot && member.voice.channelId);
        const activeIds = new Set(await db.getActiveSessionUserIds(presenceGuildId));
        for (const userId of activeIds) {
          const member = members.get(userId);
          if (!member?.voice?.channelId || member.voice.channelId === AFK_CHANNEL_ID) {
            await db.endVoiceSession(userId, presenceGuildId);
          }
        }
        for (const [, member] of voiceMembers) {
          if (member.voice.channelId !== AFK_CHANNEL_ID && !activeIds.has(member.id)) {
            await db.startVoiceSession(member.id, presenceGuildId, member.voice.channelId);
          }
        }
      }
    }
  }

  // --- DIAGNOSTYKA UPRAWNIEŃ ---
  const guildId = process.env.GUILD_ID;
  const cleanChannelId = process.env.CLEAN_CHANNEL_ID;
  if (guildId && guildId !== 'twoje_guild_id_tutaj') {
    try {
      const guild = await client.guilds.fetch(guildId);
      console.log(`[Diagnostyka] Połączono z serwerem: ${guild.name}`);
      
      const channels = await guild.channels.fetch();
      const voiceChannels = channels.filter(c => c && typeof c.isVoiceBased === 'function' && c.isVoiceBased());
      console.log(`[Diagnostyka] Widoczne kanały głosowe (${voiceChannels.size}): ${voiceChannels.map(c => `#${c.name}`).join(', ') || 'Brak'}`);
      
      const hasCleanChannel = channels.has(cleanChannelId);
      if (hasCleanChannel) {
        const cleanChan = channels.get(cleanChannelId);
        console.log(`[Diagnostyka] ✅ Kanał do czyszczenia #${cleanChan.name} jest widoczny dla bota.`);
      } else {
        console.log(`[Diagnostyka] ❌ OSTRZEŻENIE: Kanał do czyszczenia o ID ${cleanChannelId} NIE jest widoczny dla bota! Sprawdź, czy ID jest poprawne i czy bot ma do niego dostęp.`);
      }

      // Inicjalizacja zarządzanych kanałów głosowych (pokoi prywatnych)
      await initManagedVoiceChannels(guild);
      await registerExistingDynamicRooms(guild);
      const entryChannel = await guild.channels.fetch(PRIVATE_ROOM_ENTRY_CHANNEL_ID).catch(() => null);
      await ensureEntryChannel(entryChannel);
    } catch (err) {
      console.error('[Diagnostyka] Błąd pobierania danych o serwerze:', err.message);
    }
  }

  // Definicja komend Slash
  const commands = [
    {
      name: 'profile',
      description: 'Pokazuje szczegółowy profil aktywności głosowej użytkownika (dzisiaj, tydzień, miesiąc, łącznie).',
      options: [
        {
          name: 'uzytkownik',
          type: ApplicationCommandOptionType.User,
          description: 'Użytkownik, którego profil chcesz zobaczyć (domyślnie: Ty).',
          required: false
        }
      ]
    },
    {
      name: 'time',
      description: 'Pokazuje czas spędzony na kanałach głosowych.',
      options: [
        {
          name: 'uzytkownik',
          type: ApplicationCommandOptionType.User,
          description: 'Użytkownik, którego czas chcesz sprawdzić (opcjonalnie).',
          required: false
        },
        {
          name: 'okres',
          type: ApplicationCommandOptionType.String,
          description: 'Wybierz okres czasu (domyślnie: łącznie).',
          required: false,
          choices: [
            { name: '🏆 Łącznie (All-time)', value: 'all' },
            { name: '📅 Dzisiaj', value: 'today' },
            { name: '📆 Ten tydzień', value: 'week' },
            { name: '🗓️ Ten miesiąc', value: 'month' }
          ]
        }
      ]
    },
    {
      name: 'daily',
      description: 'Pokazuje czas spędzony na kanałach głosowych w dniu dzisiejszym.',
      options: [
        {
          name: 'uzytkownik',
          type: ApplicationCommandOptionType.User,
          description: 'Użytkownik, którego czas chcesz sprawdzić (opcjonalnie).',
          required: false
        }
      ]
    },
    {
      name: 'weekly',
      description: 'Pokazuje czas spędzony na kanałach głosowych w bieżącym tygodniu.',
      options: [
        {
          name: 'uzytkownik',
          type: ApplicationCommandOptionType.User,
          description: 'Użytkownik, którego czas chcesz sprawdzić (opcjonalnie).',
          required: false
        }
      ]
    },
    {
      name: 'monthly',
      description: 'Pokazuje czas spędzony na kanałach głosowych w bieżącym miesiącu.',
      options: [
        {
          name: 'uzytkownik',
          type: ApplicationCommandOptionType.User,
          description: 'Użytkownik, którego czas chcesz sprawdzić (opcjonalnie).',
          required: false
        }
      ]
    },
    {
      name: 'leaderboard',
      description: 'Pokazuje ranking użytkowników z największą ilością czasu na kanałach głosowych.',
      options: [
        {
          name: 'okres',
          type: ApplicationCommandOptionType.String,
          description: 'Wybierz okres rankingu (domyślnie: łącznie).',
          required: false,
          choices: [
            { name: '🏆 Łącznie (All-time)', value: 'all' },
            { name: '📅 Dzisiaj', value: 'today' },
            { name: '📆 Ten tydzień', value: 'week' },
            { name: '🗓️ Ten miesiąc', value: 'month' }
          ]
        },
        {
          name: 'strona',
          type: ApplicationCommandOptionType.Integer,
          description: 'Numer strony rankingu (np. 1, 2, 3...).',
          required: false,
          min_value: 1
        }
      ]
    },
    {
      name: 'czasyz',
      description: 'Pokazuje czasy spędzone na kanałach głosowych w wybranym roku (np. 2026).',
      options: [
        {
          name: 'rok',
          type: ApplicationCommandOptionType.Integer,
          description: 'Rok, dla którego chcesz sprawdzić czasy (np. 2026).',
          required: true,
          min_value: 2020,
          max_value: 2100
        },
        {
          name: 'uzytkownik',
          type: ApplicationCommandOptionType.User,
          description: 'Użytkownik, którego wynik z danego roku chcesz sprawdzić (opcjonalnie).',
          required: false
        },
        {
          name: 'strona',
          type: ApplicationCommandOptionType.Integer,
          description: 'Numer strony rankingu (np. 1, 2, 3...).',
          required: false,
          min_value: 1
        }
      ]
    },
    {
      name: 'afkczasy',
      description: 'Pokazuje czas spędzony na kanale AFK (łącznie lub dla wybranej osoby).',
      options: [
        {
          name: 'osoba',
          type: ApplicationCommandOptionType.User,
          description: 'Osoba, której czas AFK chcesz sprawdzić (opcjonalnie).',
          required: false
        }
      ]
    },
    {
      name: 'clear',
      description: 'Usuwa wybraną liczbę wiadomości z obecnego kanału (Admin).',
      default_member_permissions: PermissionFlagsBits.ManageMessages.toString(),
      options: [
        {
          name: 'ilosc',
          type: ApplicationCommandOptionType.Integer,
          description: 'Liczba wiadomości do usunięcia (1-1000).',
          required: true,
          min_value: 1,
          max_value: 1000
        },
        {
          name: 'usun_bardzo_stare',
          type: ApplicationCommandOptionType.Boolean,
          description: 'Czy usuwać wiadomości starsze niż 14 dni (domyślnie: Tak)?',
          required: false
        },
        {
          name: 'opoznienie_sekundy',
          type: ApplicationCommandOptionType.Integer,
          description: 'Opóźnienie między usuwaniem starych wiadomości w sekundach (domyślnie 2, min 1, max 60).',
          required: false,
          min_value: 1,
          max_value: 60
        },
        {
          name: 'starsze_niz_minuty',
          type: ApplicationCommandOptionType.Integer,
          description: 'Usuń tylko wiadomości starsze niż X minut (np. 120 dla 2h).',
          required: false,
          min_value: 0
        }
      ]
    },
    {
      name: 'stop',
      description: 'Zatrzymuje aktywne powolne usuwanie wiadomości na tym kanale (Admin).',
      default_member_permissions: PermissionFlagsBits.ManageMessages.toString()
    },
    {
      name: 'autoclean',
      description: 'Włącza lub wyłącza automatyczne czyszczenie kanału (Admin).',
      default_member_permissions: PermissionFlagsBits.ManageMessages.toString(),
      options: [
        {
          name: 'status',
          type: ApplicationCommandOptionType.Boolean,
          description: 'Czy automatyczne czyszczenie ma być włączone?',
          required: true
        }
      ]
    }
  ];

  // Rejestracja komend Slash
  try {
    const guildId = process.env.GUILD_ID;
    if (guildId && guildId !== 'twoje_guild_id_tutaj') {
      const guild = await client.guilds.fetch(guildId);
      await guild.commands.set(commands);
      console.log(`Zarejestrowano komendy Slash lokalnie dla serwera: ${guild.name}`);
    } else {
      await client.application.commands.set(commands);
      console.log('Zarejestrowano komendy Slash globalnie.');
    }
  } catch (error) {
    console.error('Błąd podczas rejestracji komend Slash:', error.message);
  }

  // Uruchomienie pętli aktualizujących
  updatePresence();
  updateApplicationBio();
  setInterval(updatePresence, 300000); // rotacja statusu co 5 minut
  setInterval(updateApplicationBio, 300000); // co 5 minut (bezpiecznie przed rate limitem)
  setInterval(async () => {
    await db.checkpointActiveSessions();
    const guildId = process.env.GUILD_ID;
    if (guildId) {
      const activeUserIds = await db.getActiveSessionUserIds(guildId);
      for (const uid of activeUserIds) {
        await checkAndNotifyWeeklyMilestones(uid, guildId);
      }
    }
  }, 300000); // co 5 minut zapisywanie sesji i sprawdzanie progów 50h/100h w tle

  // Uruchomienie pętli automatycznego usuwania wiadomości
  startAutoCleanLoop();
});

// ============================================================================
// --- SYSTEM ZARZĄDZANIA PRYWATNYMI KANAŁAMI GŁOSOWYMI (CLAIM-TO-OWN) ---
// ============================================================================

// Pamięć podręczna stanu zarządzanych pokoi głosowych
const managedRooms = new Map();
const dynamicPrivateRooms = new Map();
const userPrivateRooms = new Map();
const roomOperationLocks = new Set();
const roomOperationTimestamps = new Map();
const adminLogEntries = [];

const PRIVATE_ROOM_ENTRY_CHANNEL_ID = '1543629049212182588';
const PRIVATE_ROOM_CATEGORY_ID = '1543639402335436890';
const ADMIN_USER_ID = '248464260991156225';
const PRIVATE_ROOM_ENTRY_NAME = '➕ ● Stwórz swój pokój';
const PRIVATE_ROOM_ENTRY_STATUS = '🔑 Wejdź, aby utworzyć prywatny kanał';
const PRIVATE_ROOM_ENTRY_STATUS_DELAY_MS = 60 * 1000;
const DYNAMIC_ROOM_NAME_PREFIX = '🔒 Pokój - ';
const PRIVATE_ROOM_DELETE_DELAY_MS = 3 * 60 * 1000;
const PRIVATE_ROOM_CREATE_COOLDOWN_MS = 2000;
const PRIVATE_ROOM_DELETE_COOLDOWN_MS = 5000;
const CHANNEL_RENAME_COOLDOWN_MS = 2 * 60 * 1000;
const CHANNEL_STATUS_COOLDOWN_MS = 30 * 1000;
const ROOM_SETTINGS_COOLDOWN_MS = 30 * 1000;
const PRIVATE_ROOM_DELETE_RETRY_DELAY_MS = 2 * 60 * 1000;
const PRIVATE_ROOM_DELETE_MAX_ATTEMPTS = 20;
const DYNAMIC_ROOM_RESTORE_COOLDOWN_MS = 30 * 1000;
let privateRoomEntryStatusTimer = null;

function addAdminLog(message) {
  adminLogEntries.push({ timestamp: Date.now(), message });
  const cutoff = Date.now() - 6 * 60 * 60 * 1000;
  while (adminLogEntries.length > 0 && adminLogEntries[0].timestamp < cutoff) {
    adminLogEntries.shift();
  }
}

function getRecentAdminLogs() {
  const cutoff = Date.now() - 6 * 60 * 60 * 1000;
  return adminLogEntries
    .filter(entry => entry.timestamp >= cutoff)
    .map(entry => `[${new Date(entry.timestamp).toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw' })}] ${entry.message}`);
}

function splitDiscordMessage(text, maxLength = 1900) {
  const chunks = [];
  for (let index = 0; index < text.length; index += maxLength) {
    chunks.push(text.slice(index, index + maxLength));
  }
  return chunks.length > 0 ? chunks : ['Brak logów z ostatnich 6 godzin.'];
}

async function sendAdminLogs(target) {
  const logs = getRecentAdminLogs();
  const header = '📋 Logi bota z ostatnich 6 godzin:\n';
  for (const chunk of splitDiscordMessage(logs.join('\n'), 1800)) {
    await target.send(`${header}${chunk}`);
  }
}

async function ensureEntryChannel(channel, updateStatus = true) {
  if (!channel || channel.id !== PRIVATE_ROOM_ENTRY_CHANNEL_ID || typeof channel.isVoiceBased !== 'function' || !channel.isVoiceBased()) return;

  try {
    if (channel.name !== PRIVATE_ROOM_ENTRY_NAME) {
      await channel.edit({ name: PRIVATE_ROOM_ENTRY_NAME }, 'Ustawienie stałej nazwy kanału wejściowego');
    }
    if (updateStatus) {
      await setVoiceChannelStatus(channel, PRIVATE_ROOM_ENTRY_STATUS);
    }
  } catch (err) {
    console.warn(`[DynamicVoice] Nie udało się ustawić wyglądu kanału wejściowego: ${err.message}`);
  }
}

function formatPrivateRoomNumber(number) {
  return String(number).padStart(3, '0');
}

function formatWarsawTime(timestamp) {
  return new Intl.DateTimeFormat('pl-PL', {
    timeZone: 'Europe/Warsaw',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(new Date(timestamp));
}

function getActivePrivateRoomStatus(roomData) {
  return roomData?.roomNumber
    ? `🔊 ID:${formatPrivateRoomNumber(roomData.roomNumber)} • Prywatny pokój`
    : '🔊 Prywatny pokój';
}

async function applyPrivateRoomIdentity(channel, member, roomData) {
  if (!roomData.roomNumber) {
    roomData.roomNumber = await db.getNextPrivateRoomNumber();
  }

  if (!roomData.roomNumber) return;

  const formattedNumber = formatPrivateRoomNumber(roomData.roomNumber);
  const numberLabel = `ID:${formattedNumber}`;

  if (channel.name.startsWith(DYNAMIC_ROOM_NAME_PREFIX)) {
    const cleanName = channel.name.replace(/\s*•\s*ID:\d+\s*$/, '');
    if (cleanName !== channel.name) {
      await channel.edit({ name: cleanName }, 'Usunięcie numeru z nazwy prywatnego pokoju').catch(() => null);
    }
  }

  await setVoiceChannelStatus(channel, `🔊 ${numberLabel} • Prywatny pokój`);
}

function scheduleEntryChannelStatusRestore(channel) {
  if (privateRoomEntryStatusTimer) clearTimeout(privateRoomEntryStatusTimer);

  privateRoomEntryStatusTimer = setTimeout(async () => {
    privateRoomEntryStatusTimer = null;
    const currentChannel = await client.channels.fetch(PRIVATE_ROOM_ENTRY_CHANNEL_ID).catch(() => null);
    if (!currentChannel || currentChannel.id !== channel.id || currentChannel.members.some(member => !member.user.bot)) return;

    await ensureEntryChannel(currentChannel, true);
    addAdminLog('Przywrócono status pustego kanału wejściowego po 1 minucie.');
  }, PRIVATE_ROOM_ENTRY_STATUS_DELAY_MS);
}

function isDynamicPrivateRoom(channelOrId) {
  if (!channelOrId) return false;
  const id = typeof channelOrId === 'string' ? channelOrId : channelOrId.id;
  return Boolean(id && dynamicPrivateRooms.has(id));
}

async function registerExistingDynamicRooms(guild) {
  const channels = await guild.channels.fetch().catch(() => null);
  if (!channels) return;

  for (const channel of channels.values()) {
    if (!channel || typeof channel.isVoiceBased !== 'function' || !channel.isVoiceBased() || channel.parentId !== PRIVATE_ROOM_CATEGORY_ID) continue;

    let createdForUserId = null;
    let createdByBot = false;
    const roomNumberMatch = channel.name.match(/ID:(\d+)/);
    const roomNumber = roomNumberMatch ? Number(roomNumberMatch[1]) : null;

    if (channel.name.startsWith(DYNAMIC_ROOM_NAME_PREFIX)) {
      const displayName = channel.name
        .slice(DYNAMIC_ROOM_NAME_PREFIX.length)
        .replace(/\s*•\s*ID:\d+\s*$/, '')
        .trim();
      const matchingMember = guild.members.cache.find(member =>
        member.displayName === displayName || member.user.username === displayName
      );
      createdForUserId = matchingMember?.id || null;
    }

    if (!createdForUserId || dynamicPrivateRooms.has(channel.id)) continue;

    dynamicPrivateRooms.set(channel.id, {
      createdByBot,
      createdForUserId,
      createdAt: null,
      roomNumber,
      originalPosition: channel.rawPosition,
      deleteTimer: null,
      restoreTimer: null
    });

    if (roomNumber) {
      await db.ensurePrivateRoomCounterAtLeast(roomNumber);
    }

    if (!userPrivateRooms.has(createdForUserId)) {
      userPrivateRooms.set(createdForUserId, channel.id);
    }
  }
}

async function findExistingPrivateRoomForUser(member) {
  const mappedChannelId = userPrivateRooms.get(member.id);
  const mappedChannel = mappedChannelId
    ? await client.channels.fetch(mappedChannelId).catch(() => null)
    : null;

  if (mappedChannel && isDynamicPrivateRoom(mappedChannel) && mappedChannel.parentId === PRIVATE_ROOM_CATEGORY_ID) {
    return mappedChannel;
  }

  if (mappedChannelId) userPrivateRooms.delete(member.id);

  for (const [channelId, roomData] of dynamicPrivateRooms.entries()) {
    if (roomData.createdForUserId !== member.id) continue;

    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (channel && channel.parentId === PRIVATE_ROOM_CATEGORY_ID) {
      userPrivateRooms.set(member.id, channel.id);
      return channel;
    }

    dynamicPrivateRooms.delete(channelId);
    managedRooms.delete(channelId);
  }

  const channels = await member.guild.channels.fetch().catch(() => null);
  const legacyChannel = channels?.find(channel =>
    channel &&
    typeof channel.isVoiceBased === 'function' &&
    channel.isVoiceBased() &&
    channel.parentId === PRIVATE_ROOM_CATEGORY_ID &&
    channel.name === `${DYNAMIC_ROOM_NAME_PREFIX}${member.displayName}`.slice(0, 100)
  );

  if (legacyChannel) {
    dynamicPrivateRooms.set(legacyChannel.id, {
      createdByBot: false,
      createdForUserId: member.id,
      createdAt: null,
      roomNumber: null,
      originalPosition: legacyChannel.rawPosition,
      deleteTimer: null,
      restoreTimer: null
    });
    userPrivateRooms.set(member.id, legacyChannel.id);
    return legacyChannel;
  }

  return null;
}

function canRunRoomOperation(operation, key, cooldownMs) {
  const operationKey = `${operation}:${key}`;
  const now = Date.now();
  const lastRun = roomOperationTimestamps.get(operationKey) || 0;

  if (now - lastRun < cooldownMs) return false;

  roomOperationTimestamps.set(operationKey, now);
  return true;
}

function lockRoomOperation(operation, key) {
  const lockKey = `${operation}:${key}`;
  if (roomOperationLocks.has(lockKey)) return false;
  roomOperationLocks.add(lockKey);
  return lockKey;
}

function unlockRoomOperation(lockKey) {
  if (lockKey) roomOperationLocks.delete(lockKey);
}

function scheduleDynamicPrivateRoomDeletion(channel, delayMs = PRIVATE_ROOM_DELETE_DELAY_MS, attempt = 0) {
  const roomData = dynamicPrivateRooms.get(channel.id);
  if (!roomData) return;

  const hadDeleteTimer = Boolean(roomData.deleteTimer);
  if (roomData.deleteTimer) clearTimeout(roomData.deleteTimer);
  roomData.deleteAttempts = attempt;
  roomData.deleteScheduledAt = Date.now() + delayMs;

  if (!hadDeleteTimer) {
    setVoiceChannelStatus(
      channel,
      `⏳ Pusty • usunięcie o ${formatWarsawTime(roomData.deleteScheduledAt)}`
    );
  }

  roomData.deleteTimer = setTimeout(async () => {
    const currentChannel = await client.channels.fetch(channel.id).catch(() => null);
    const currentRoomData = dynamicPrivateRooms.get(channel.id);

    if (!currentChannel || !currentRoomData) return;
    if (currentRoomData.createdByBot !== true) return;
    if (currentChannel.parentId !== PRIVATE_ROOM_CATEGORY_ID) return;
    if (currentChannel.members.some(member => !member.user.bot)) {
      currentRoomData.deleteTimer = null;
      currentRoomData.deleteAttempts = 0;
      return;
    }
    if (attempt >= PRIVATE_ROOM_DELETE_MAX_ATTEMPTS) {
      console.warn(`[DynamicVoice] Zakończono kolejkę usuwania kanału ${channel.id} po ${attempt} nieudanych próbach.`);
      currentRoomData.deleteTimer = null;
      return;
    }
    if (!canRunRoomOperation('delete', channel.id, PRIVATE_ROOM_DELETE_COOLDOWN_MS)) {
      scheduleDynamicPrivateRoomDeletion(channel, PRIVATE_ROOM_DELETE_RETRY_DELAY_MS, attempt + 1);
      return;
    }

    const lockKey = lockRoomOperation('delete', channel.id);
    if (!lockKey) {
      scheduleDynamicPrivateRoomDeletion(channel, PRIVATE_ROOM_DELETE_RETRY_DELAY_MS, attempt + 1);
      return;
    }

    try {
      await currentChannel.delete('Automatyczne usunięcie pustego prywatnego pokoju po 3 minutach');
      await db.incrementBotActions();
      await db.incrementBotStat('deleted_channels');
      dynamicPrivateRooms.delete(channel.id);
      if (userPrivateRooms.get(currentRoomData.createdForUserId) === channel.id) {
        userPrivateRooms.delete(currentRoomData.createdForUserId);
      }
      managedRooms.delete(channel.id);
      addAdminLog(`Usunięto pusty pokój #${currentChannel.name} (${channel.id}).`);
      console.log(`[DynamicVoice] Usunięto pusty kanał #${currentChannel.name} po oczekiwaniu 3 minut.`);
    } catch (err) {
      console.warn(`[DynamicVoice] Nie udało się usunąć kanału ${channel.id}:`, err.message);
      scheduleDynamicPrivateRoomDeletion(channel, PRIVATE_ROOM_DELETE_RETRY_DELAY_MS, attempt + 1);
    } finally {
      unlockRoomOperation(lockKey);
    }
  }, delayMs);
}

function scheduleDynamicPrivateRoomRestore(channelId, delayMs = 2 * 60 * 1000, attempt = 0) {
  const roomData = dynamicPrivateRooms.get(channelId);
  if (!roomData || roomData.createdByBot !== true) return;

  if (roomData.restoreTimer) clearTimeout(roomData.restoreTimer);
  roomData.restoreTimer = setTimeout(async () => {
    const channel = await client.channels.fetch(channelId).catch(() => null);
    const currentRoomData = dynamicPrivateRooms.get(channelId);
    if (!channel || !currentRoomData || currentRoomData.createdByBot !== true) return;
    if (channel.parentId === PRIVATE_ROOM_CATEGORY_ID) {
      currentRoomData.restoreTimer = null;
      return;
    }
    if (attempt >= 10) {
      addAdminLog(`Nie udało się przywrócić pokoju ${channelId} do kategorii po 10 próbach.`);
      currentRoomData.restoreTimer = null;
      return;
    }
    if (!canRunRoomOperation('restore', channelId, DYNAMIC_ROOM_RESTORE_COOLDOWN_MS)) {
      scheduleDynamicPrivateRoomRestore(channelId, delayMs, attempt + 1);
      return;
    }

    const lockKey = lockRoomOperation('restore', channelId);
    if (!lockKey) {
      scheduleDynamicPrivateRoomRestore(channelId, delayMs, attempt + 1);
      return;
    }

    try {
      await channel.edit({
        parent: PRIVATE_ROOM_CATEGORY_ID,
        position: currentRoomData.originalPosition
      }, 'Ponowienie przywrócenia dynamicznego pokoju do kategorii');
      currentRoomData.restoreTimer = null;
      addAdminLog(`Przywrócono pokój #${channel.name} (${channel.id}) do kategorii po ponowieniu próby.`);
    } catch (err) {
      scheduleDynamicPrivateRoomRestore(channelId, delayMs, attempt + 1);
      if (attempt === 9) addAdminLog(`Ostatnia próba przywrócenia pokoju ${channelId} nie powiodła się: ${err.message}`);
    } finally {
      unlockRoomOperation(lockKey);
    }
  }, delayMs);
}

// Pobranie listy ID skonfigurowanych kanałów zarządzanych z .env (z wbudowanym ID kanału)
function getManagedVoiceChannelIds() {
  const raw = process.env.MANAGED_VOICE_CHANNEL_IDS || '1543629049212182588';
  return raw
    .split(',')
    .map(id => id.trim())
    .filter(id => id.length > 0 && id !== 'twoje_id_kanalu');
}


// Pobranie lub utworzenie obiektu stanu dla danego kanału
function getOrCreateRoom(channel) {
  if (!managedRooms.has(channel.id)) {
    managedRooms.set(channel.id, {
      channelId: channel.id,
      guildId: channel.guild.id,
      ownerId: null,
      defaultName: channel.name || '🔊 Pokój Prywatny',
      isPrivate: false,       // true = kanał ukryty dla @everyone
      isLocked: false,        // true = zakaz dołączania dla @everyone
      userLimit: channel.userLimit || 0,
      isMutedGuests: false,   // true = goście mają zakaz mówienia
      allowedUserIds: new Set(),
      blockedUserIds: new Set(),
      panelMessageId: null,
      claimedAt: null,
      idleStatusTimer: null
    });
  }
  return managedRooms.get(channel.id);
}


// Czyszczenie starych wiadomości na czacie kanału głosowego (z opcją zachowania aktywnego panelu)
async function cleanChannelChat(channel, preserveMessageId = null) {
  try {
    const messages = await channel.messages.fetch({ limit: 50 }).catch(() => null);
    if (!messages || messages.size === 0) return;

    const toDelete = messages.filter(m => !preserveMessageId || m.id !== preserveMessageId);
    if (toDelete.size === 0) return;

    if (typeof channel.bulkDelete === 'function') {
      await channel.bulkDelete(toDelete, true).catch(async () => {
        for (const msg of toDelete.values()) {
          await msg.delete().catch(() => null);
        }
      });
    } else {
      for (const msg of toDelete.values()) {
        await msg.delete().catch(() => null);
      }
    }
  } catch (err) {
    // Cicha obsługa błędów czyszczenia
  }
}

// Bezpieczne ustawianie statusu głosowego kanału (Discord API wymaga status: null przy czyszczeniu)
async function setVoiceChannelStatus(channel, statusText) {
  try {
    const statusPayload = (statusText && typeof statusText === 'string' && statusText.trim().length > 0) 
      ? statusText.trim() 
      : null;

    if (typeof channel.setStatus === 'function') {
      const result = await channel.setStatus(statusPayload).catch(() => null);
      if (result) await db.incrementBotActions();
    } else if (client.rest) {
      const result = await client.rest.put(`/channels/${channel.id}/voice-status`, {
        body: { status: statusPayload }
      }).catch(() => null);
      if (result) await db.incrementBotActions();
    }
  } catch (err) {
    // Ciche ignorowanie
  }
}



// Budowanie widoku Panelu Kontrolnego na czacie głosowym (Premium, Ultra-Czytelny UI z polami)
function buildRoomControlPanel(room, ownerMember, channel = null) {
  const ownerMention = ownerMember ? `<@${ownerMember.id}>` : 'Brak';
  const membersCount = channel ? channel.members.filter(m => !m.user.bot).size : 1;
  const limitDisplay = room.userLimit > 0 ? `${membersCount} / ${room.userLimit} osób` : `${membersCount} (brak limitu)`;

  const visBadge = room.isPrivate ? '🔴 `Ukryty (Prywatny)`' : '🟢 `Widoczny (Publiczny)`';
  const lockBadge = room.isLocked ? '🔴 `Zablokowany`' : '🟢 `Wstęp Wolny`';
  const micBadge = room.isMutedGuests ? '🔴 `Tylko Gospodarz`' : '🟢 `Swobodna rozmowa`';

  const embed = new EmbedBuilder()
    .setColor(room.isPrivate ? '#ED4245' : '#5865F2')
    .setTitle('🎛️ PANEL DOWODZENIA POKOJEM GŁOSOWYM')
    .setDescription(
      `Witaj w centrum zarządzania swoim pokojem głosowym!\n\n` +
      `👑 **Gospodarz pokoju:** ${ownerMention}\n` +
      `👥 **Osoby na kanale:** \`${limitDisplay}\`\n` +
      `\u200b`
    )
    .addFields(
      {
        name: '👁️ Widoczność',
        value: `> ${visBadge}`,
        inline: true
      },
      {
        name: '🚪 Dostęp do pokoju',
        value: `> ${lockBadge}`,
        inline: true
      },
      {
        name: '🎙️ Mikrofony gości',
        value: `> ${micBadge}`,
        inline: true
      }
    )
    .setFooter({ text: 'Ekipa Remontowa • Kliknij przycisk poniżej, aby zarządzać' });

  // Rząd 1: Ustawienia pokoju (5 zwięzłych przycisków w jednym rzędzie)
  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`mv_btn_vis_${room.channelId}`)
      .setLabel(room.isPrivate ? 'Odkryj' : 'Ukryj')
      .setEmoji(room.isPrivate ? '👁️' : '🕶️')
      .setStyle(room.isPrivate ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`mv_btn_lock_${room.channelId}`)
      .setLabel(room.isLocked ? 'Otwórz' : 'Zamknij')
      .setEmoji(room.isLocked ? '🔓' : '🔒')
      .setStyle(room.isLocked ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`mv_btn_limit_${room.channelId}`)
      .setLabel('Limit')
      .setEmoji('👥')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`mv_btn_rename_${room.channelId}`)
      .setLabel('Nazwa')
      .setEmoji('✏️')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`mv_btn_status_${room.channelId}`)
      .setLabel('Status')
      .setEmoji('💬')
      .setStyle(ButtonStyle.Primary)
  );

  // Rząd 2: Ludzie, wyciszanie i reset (5 zwięzłych przycisków w drugim rzędzie)
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`mv_btn_mute_${room.channelId}`)
      .setLabel(room.isMutedGuests ? 'Odcisz' : 'Wycisz')
      .setEmoji(room.isMutedGuests ? '🔊' : '🔇')
      .setStyle(room.isMutedGuests ? ButtonStyle.Success : ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`mv_btn_invite_${room.channelId}`)
      .setLabel('Zaproś')
      .setEmoji('➕')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`mv_btn_kick_${room.channelId}`)
      .setLabel('Wyrzuć')
      .setEmoji('🚫')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`mv_btn_transfer_${room.channelId}`)
      .setLabel('Korona')
      .setEmoji('👑')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`mv_btn_reset_${room.channelId}`)
      .setLabel('Reset')
      .setEmoji('🔄')
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row1, row2] };
}

// Odświeżenie wiadomości panelu na czacie kanału
async function refreshPanelMessage(channel, room, ownerMember) {
  try {
    if (!room.panelMessageId) return;
    const panelMsg = await channel.messages.fetch(room.panelMessageId).catch(() => null);
    if (panelMsg) {
      const panel = buildRoomControlPanel(room, ownerMember, channel);
      await panelMsg.edit({
        content: room.ownerId ? `👋 Witaj <@${room.ownerId}>! Oto Twój prywatny panel kontrolny pokoju:` : undefined,
        ...panel
      }).catch(() => null);
    }
  } catch (err) {
    // Ignoruj błędy
  }
}

// Synchronizacja uprawnień kanału Discord zgodnie ze stanem pokoju
async function syncRoomPermissions(channel, room) {
  try {
    const overwrites = [];

    // Uprawnienia Bota (zawsze pełna kontrola i prawo do pisania)
    overwrites.push({
      id: client.user.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.Connect,
        PermissionFlagsBits.Speak,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.ManageRoles,
        PermissionFlagsBits.MoveMembers,
        PermissionFlagsBits.MuteMembers,
        PermissionFlagsBits.DeafenMembers,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.EmbedLinks
      ]
    });

    // Uprawnienia dla @everyone (brak podglądu czatu panelu dla gości)
    const everyoneAllow = [];
    const everyoneDeny = [
      PermissionFlagsBits.ReadMessageHistory,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.MoveMembers
    ];

    if (room.isPrivate) {
      everyoneDeny.push(PermissionFlagsBits.ViewChannel);
      everyoneDeny.push(PermissionFlagsBits.Connect);
    } else {
      everyoneAllow.push(PermissionFlagsBits.ViewChannel);
      if (room.isLocked) {
        everyoneDeny.push(PermissionFlagsBits.Connect);
      } else {
        everyoneAllow.push(PermissionFlagsBits.Connect);
      }
    }

    if (room.isMutedGuests) {
      everyoneDeny.push(PermissionFlagsBits.Speak);
      everyoneDeny.push(PermissionFlagsBits.UseVAD);
    }

    overwrites.push({
      id: channel.guild.roles.everyone.id,
      allow: everyoneAllow,
      deny: everyoneDeny
    });

    // Uprawnienia Gospodarza (Właściciela) - pełny dostęp do pokoju i czatu panelu
    if (room.ownerId) {
      overwrites.push({
        id: room.ownerId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.Connect,
          PermissionFlagsBits.Speak,
          PermissionFlagsBits.MoveMembers,
          PermissionFlagsBits.MuteMembers,
          PermissionFlagsBits.DeafenMembers,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.AttachFiles
        ]
      });
    }

    // Uprawnienia dla zaproszonych gości (Biała lista - mogą rozmawiać, ale nie widzą czatu panelu)
    for (const userId of room.allowedUserIds) {
      if (userId === room.ownerId) continue;
      const allowPerms = [
        PermissionFlagsBits.ViewChannel, 
        PermissionFlagsBits.Connect
      ];
      const denyPerms = [
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.MoveMembers
      ];

      if (room.isMutedGuests) {
        denyPerms.push(PermissionFlagsBits.Speak);
      } else {
        allowPerms.push(PermissionFlagsBits.Speak);
      }

      overwrites.push({
        id: userId,
        allow: allowPerms,
        deny: denyPerms
      });
    }

    // Uprawnienia dla zablokowanych użytkowników (Czarna lista)
    for (const userId of room.blockedUserIds) {
      if (userId === room.ownerId) continue;
      overwrites.push({
        id: userId,
        deny: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.Connect,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory
        ]
      });
    }

    await channel.permissionOverwrites.set(overwrites);
  } catch (err) {
    console.error(`[ManagedVoice] ⚠️ Błąd synchronizacji uprawnień na kanale #${channel.name}: ${err.message}`);
  }
}

// Przejęcie kanału przez pierwszego użytkownika
async function claimRoom(channel, member) {
  const room = getOrCreateRoom(channel);
  if (room.idleStatusTimer) {
    clearTimeout(room.idleStatusTimer);
    room.idleStatusTimer = null;
  }

  room.ownerId = member.id;
  room.isPrivate = true; // domyślnie ukryty dla reszty serwera
  room.isLocked = false;
  room.userLimit = 0;
  room.isMutedGuests = false;
  room.allowedUserIds.clear();
  room.blockedUserIds.clear();
  room.claimedAt = Date.now();

  console.log(`[ManagedVoice] Użytkownik ${member.user.tag} został Gospodarzem kanału #${channel.name}.`);

  // 1. Zsynchronizuj uprawnienia i ustaw status gospodarza w kanale
  await Promise.allSettled([
    setVoiceChannelStatus(channel, `👑 Gospodarz: ${member.displayName}`),
    syncRoomPermissions(channel, room)
  ]);

  // 2. Wysłanie nowego panelu na czat głosowy
  try {
    const panelPayload = buildRoomControlPanel(room, member, channel);
    const msg = await channel.send({
      content: `👋 Witaj <@${member.id}>! Oto Twój prywatny panel kontrolny pokoju:`,
      ...panelPayload
    });
    await db.incrementBotActions();
    await db.incrementBotStat('sent_messages');
    room.panelMessageId = msg.id;
    console.log(`[ManagedVoice] ✅ Panel wysłany dla ${member.user.tag}, ID: ${msg.id}`);
  } catch (err) {
    console.error('[ManagedVoice] Błąd wysyłania panelu na czat:', err.message);
  }
}

async function createDynamicPrivateRoom(member) {
  const existingChannel = await findExistingPrivateRoomForUser(member);
  if (existingChannel) {
    const roomData = dynamicPrivateRooms.get(existingChannel.id);
    const room = getOrCreateRoom(existingChannel);

    if (roomData?.deleteTimer) {
      clearTimeout(roomData.deleteTimer);
      roomData.deleteTimer = null;
      roomData.deleteAttempts = 0;
    }

    if (!room.ownerId) {
      await claimRoom(existingChannel, member);
    }

    await applyPrivateRoomIdentity(existingChannel, member, roomData);

    await member.voice.setChannel(existingChannel, 'Powrót do istniejącego prywatnego pokoju');
    await db.incrementBotActions();
    await db.incrementBotStat('moved_members');
    addAdminLog(`${member.user.tag} wrócił do istniejącego pokoju #${existingChannel.name}.`);
    console.log(`[DynamicVoice] ${member.user.tag} został przeniesiony do istniejącego kanału #${existingChannel.name}.`);
    return existingChannel;
  }

  const guild = member.guild;
  const category = await guild.channels.fetch(PRIVATE_ROOM_CATEGORY_ID).catch(() => null);

  if (!category || category.type !== ChannelType.GuildCategory) {
    console.warn(`[DynamicVoice] Kategoria ${PRIVATE_ROOM_CATEGORY_ID} nie istnieje lub nie jest kategorią.`);
    return null;
  }

  const botMember = guild.members.me || await guild.members.fetch(client.user.id).catch(() => null);
  const categoryPermissions = botMember ? category.permissionsFor(botMember) : null;
  const missingPermissions = [
    [PermissionFlagsBits.ManageChannels, 'Manage Channels'],
    [PermissionFlagsBits.MoveMembers, 'Move Members']
  ].filter(([permission]) => !categoryPermissions?.has(permission));

  if (missingPermissions.length > 0) {
    const missingNames = missingPermissions.map(([, name]) => name).join(', ');
    addAdminLog(`Nie można utworzyć pokoju dla ${member.user.tag}. Brak uprawnień: ${missingNames}.`);
    console.warn(`[DynamicVoice] Brak uprawnień do obsługi pokoju: ${missingNames}.`);
    return null;
  }

  if (!canRunRoomOperation('create', member.id, PRIVATE_ROOM_CREATE_COOLDOWN_MS)) {
    console.warn(`[DynamicVoice] Pominięto zbyt szybkie tworzenie pokoju dla ${member.user.tag}.`);
    return null;
  }

  const lockKey = lockRoomOperation('create', member.id);
  if (!lockKey) return null;

  let channel = null;
  try {
    channel = await guild.channels.create({
      name: `${DYNAMIC_ROOM_NAME_PREFIX}${member.displayName}`.slice(0, 100),
      type: ChannelType.GuildVoice,
      parent: PRIVATE_ROOM_CATEGORY_ID,
      reason: `Utworzenie prywatnego pokoju dla ${member.user.tag}`
    });
    await db.incrementBotActions();
    await db.incrementBotStat('created_channels');

    dynamicPrivateRooms.set(channel.id, {
      createdByBot: true,
      createdForUserId: member.id,
      createdAt: Date.now(),
      roomNumber: null,
      originalPosition: channel.rawPosition,
      deleteTimer: null
    });
    userPrivateRooms.set(member.id, channel.id);

    getOrCreateRoom(channel);
    await claimRoom(channel, member);
    await applyPrivateRoomIdentity(channel, member, dynamicPrivateRooms.get(channel.id));
    await member.voice.setChannel(channel, 'Przeniesienie do nowego prywatnego pokoju');
    await db.incrementBotActions();
    await db.incrementBotStat('moved_members');

    addAdminLog(`Utworzono pokój #${channel.name} (${channel.id}) dla ${member.user.tag}.`);
    console.log(`[DynamicVoice] Utworzono kanał #${channel.name} dla ${member.user.tag}.`);
    return channel;
  } catch (err) {
    addAdminLog(`Nie udało się utworzyć pokoju dla ${member.user.tag}: ${err.message}`);
    console.error(`[DynamicVoice] Błąd tworzenia pokoju dla ${member.user.tag}:`, err.message);
    if (channel) {
      dynamicPrivateRooms.delete(channel.id);
      if (userPrivateRooms.get(member.id) === channel.id) userPrivateRooms.delete(member.id);
      managedRooms.delete(channel.id);
      if (channel.parentId === PRIVATE_ROOM_CATEGORY_ID) {
        const deletedChannel = await channel.delete('Sprzątanie kanału po nieudanym tworzeniu pokoju').catch(() => null);
        if (deletedChannel) await db.incrementBotActions();
      }
    }
    return null;
  } finally {
    unlockRoomOperation(lockKey);
  }
}

// Przekazanie własności innemu użytkownikowi (automatyczne lub ręczne)
async function transferRoomOwnership(channel, newOwnerMember, isAutomatic = true) {
  const room = getOrCreateRoom(channel);
  if (room.idleStatusTimer) {
    clearTimeout(room.idleStatusTimer);
    room.idleStatusTimer = null;
  }

  room.ownerId = newOwnerMember.id;
  room.allowedUserIds.delete(newOwnerMember.id);

  console.log(`[ManagedVoice] Gospodarz kanału #${channel.name} zmieniony na ${newOwnerMember.user.tag}.`);

  // Jeśli nowy gospodarz był wyciszony przez tryb wykładu, odcisz go
  await newOwnerMember.voice.setMute(false).catch(() => null);

  await Promise.allSettled([
    setVoiceChannelStatus(channel, `👑 Gospodarz: ${newOwnerMember.displayName}`),
    syncRoomPermissions(channel, room)
  ]);

  // Odświeżenie istniejącego panelu lub wysłanie nowego
  try {
    if (room.panelMessageId) {
      await refreshPanelMessage(channel, room, newOwnerMember);
    } else {
      const panelPayload = buildRoomControlPanel(room, newOwnerMember, channel);
      const reasonText = isAutomatic ? '(poprzedni gospodarz opuścił pokój)' : '(własność została przekazana)';
      const msg = await channel.send({
        content: `👑 **Nowy Gospodarz:** <@${newOwnerMember.id}> przejął zarządzanie tym pokojem ${reasonText}!`,
        ...panelPayload
      });
      await db.incrementBotActions();
      await db.incrementBotStat('sent_messages');
      room.panelMessageId = msg.id;
    }
  } catch (err) {
    console.error('[ManagedVoice] Błąd aktualizacji panelu po zmianie gospodarza:', err.message);
  }
}

// Błyskawiczny reset kanału do stanu wyjściowego (gdy wszyscy opuszczą pokój)
async function resetManagedRoom(channel) {
  const room = getOrCreateRoom(channel);
  if (room.idleStatusTimer) {
    clearTimeout(room.idleStatusTimer);
    room.idleStatusTimer = null;
  }

  room.ownerId = null;
  room.isPrivate = false;
  room.isLocked = false;
  room.userLimit = 0;
  room.isMutedGuests = false;
  room.allowedUserIds.clear();
  room.blockedUserIds.clear();
  room.claimedAt = null;
  room.panelMessageId = null;

  console.log(`[ManagedVoice] ⚡ Błyskawiczny reset kanału #${channel.name} do stanu początkowego.`);

  // 1. Zawsze natychmiast odblokuj i zresetuj uprawnienia dla @everyone i bota
  await channel.permissionOverwrites.set([
    {
      id: channel.guild.roles.everyone.id,
      allow: [
        PermissionFlagsBits.ViewChannel, 
        PermissionFlagsBits.Connect, 
        PermissionFlagsBits.Speak, 
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.SendMessages
      ],
      deny: []
    },
    {
      id: client.user.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.Connect,
        PermissionFlagsBits.Speak,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.ManageRoles,
        PermissionFlagsBits.MoveMembers,
        PermissionFlagsBits.MuteMembers,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.EmbedLinks
      ],
      deny: []
    }
  ]).catch(() => null);

  // 2. Skasuj status głosowy i wyczyść czat
  await Promise.allSettled([
    setVoiceChannelStatus(channel, null),
    cleanChannelChat(channel)
  ]);

  // 3. Po 30 sekundach braku aktywności ustaw estetyczny status "🟢 Wolny pokój" (tylko jeden raz)
  room.idleStatusTimer = setTimeout(async () => {
    try {
      const currentRoom = getOrCreateRoom(channel);
      const activeMembers = channel.members.filter(m => !m.user.bot);
      if (!currentRoom.ownerId && activeMembers.size === 0) {
        await setVoiceChannelStatus(channel, '🟢 Kanał wolny • Wejdź, aby przejąć! 🔏');
        console.log(`[ManagedVoice] Ustawiono status bezczynności dla kanału #${channel.name}.`);
      }
    } catch (err) {
      // Ciche ignorowanie
    }
  }, 30000);

  console.log(`[ManagedVoice] ✅ Kanał #${channel.name} został pomyślnie zresetowany i jest w 100% gotowy do użycia.`);
}

// Inicjalizacja zarządzanych kanałów przy starcie bota
async function initManagedVoiceChannels(guild) {
  const managedIds = getManagedVoiceChannelIds().filter(id => id !== PRIVATE_ROOM_ENTRY_CHANNEL_ID);
  if (managedIds.length === 0) return;

  console.log(`[ManagedVoice] Inicjalizacja ${managedIds.length} zarządzanych kanałów głosowych...`);
  for (const chanId of managedIds) {
    try {
      const channel = await guild.channels.fetch(chanId).catch(() => null);
      if (channel && typeof channel.isVoiceBased === 'function' && channel.isVoiceBased()) {
        const room = getOrCreateRoom(channel);
        const nonBots = channel.members.filter(m => !m.user.bot);
        if (nonBots.size === 0) {
          console.log(`[ManagedVoice] Kanał #${channel.name} (${chanId}) jest pusty. Ustawiam stan domyślny.`);
          await resetManagedRoom(channel);
          await setVoiceChannelStatus(channel, '🟢 Kanał wolny • Wejdź, aby przejąć! 🔏');
        } else {
          const firstMember = nonBots.first();
          console.log(`[ManagedVoice] Kanał #${channel.name} (${chanId}) ma obecnych użytkowników. Przypisuję gospodarza: ${firstMember.user.tag}.`);
          await claimRoom(channel, firstMember);
        }
      } else {
        console.warn(`[ManagedVoice] ⚠️ Kanał o ID ${chanId} nie istnieje lub nie jest kanałem głosowym!`);
      }
    } catch (err) {
      console.warn(`[ManagedVoice] Błąd inicjalizacji kanału ${chanId}:`, err.message);
    }
  }
}


// Obsługa zdarzeń głosowych dla kanałów zarządzanych (Strict Isolation)
async function handleManagedVoiceStateUpdate(oldState, newState) {
  try {
    const managedIds = getManagedVoiceChannelIds().filter(id => id !== PRIVATE_ROOM_ENTRY_CHANNEL_ID);

    const oldChannelId = oldState.channelId;
    const newChannelId = newState.channelId;

    const isOldManaged = oldChannelId && managedIds.includes(oldChannelId);
    const isNewManaged = newChannelId && managedIds.includes(newChannelId);
    const isOldDynamic = Boolean(oldChannelId && isDynamicPrivateRoom(oldChannelId));
    const isNewDynamic = Boolean(newChannelId && isDynamicPrivateRoom(newChannelId));

    const member = newState.member || oldState.member;
    if (!member || member.user.bot) return;

    if (oldChannelId === PRIVATE_ROOM_ENTRY_CHANNEL_ID && oldChannelId !== newChannelId) {
      const entryChannel = oldState.channel || await client.channels.fetch(PRIVATE_ROOM_ENTRY_CHANNEL_ID).catch(() => null);
      if (entryChannel) scheduleEntryChannelStatusRestore(entryChannel);
    }

    if (newChannelId === PRIVATE_ROOM_ENTRY_CHANNEL_ID && oldChannelId !== newChannelId) {
      if (privateRoomEntryStatusTimer) {
        clearTimeout(privateRoomEntryStatusTimer);
        privateRoomEntryStatusTimer = null;
      }
      const entryChannel = newState.channel || await client.channels.fetch(PRIVATE_ROOM_ENTRY_CHANNEL_ID).catch(() => null);
      if (entryChannel && canRunRoomOperation('entry-appearance', entryChannel.id, 30 * 1000)) {
        await ensureEntryChannel(entryChannel);
      }
      addAdminLog(`${member.user.tag} wszedł na kanał wejściowy.`);
      await createDynamicPrivateRoom(member);
      return;
    }

    if (managedIds.length === 0 && !isOldDynamic && !isNewDynamic) return;

    // GWARANCJA BEZPIECZEŃSTWA: Jeżeli zdarzenie nie dotyczy żadnego zarządzanego kanału, natychmiast kończymy!
    if (!isOldManaged && !isNewManaged && !isOldDynamic && !isNewDynamic) {
      return;
    }

    // 1. Użytkownik wszedł na zarządzany kanał
    if ((isNewManaged || isNewDynamic) && oldChannelId !== newChannelId) {
      const channel = newState.channel || await client.channels.fetch(newChannelId).catch(() => null);
      if (channel) {
        const room = getOrCreateRoom(channel);
        const nonBotMembers = channel.members.filter(m => !m.user.bot);

        console.log(`[ManagedVoice] ${member.user.tag} wszedł na kanał #${channel.name}. Liczba osób: ${nonBotMembers.size}, Aktualny gospodarz: ${room.ownerId}`);

        if (isNewDynamic && room.idleStatusTimer) {
          clearTimeout(room.idleStatusTimer);
          room.idleStatusTimer = null;
        }

        if (isNewDynamic) {
          const roomData = dynamicPrivateRooms.get(channel.id);
          if (roomData?.deleteTimer) {
            clearTimeout(roomData.deleteTimer);
            roomData.deleteTimer = null;
          }
          if (roomData) roomData.deleteAttempts = 0;
        }

        if (isNewManaged && (!room.ownerId || nonBotMembers.size <= 1)) {
          await claimRoom(channel, member);
        } else {
          if (room.isMutedGuests && member.id !== room.ownerId) {
            await member.voice.setMute(true).catch(() => null);
          }
          const ownerMember = room.ownerId ? channel.members.get(room.ownerId) : null;
          await refreshPanelMessage(channel, room, ownerMember);
        }
      }
    }

    // 2. Użytkownik opuścił zarządzany kanał
    if ((isOldManaged || isOldDynamic) && oldChannelId !== newChannelId) {
      const channel = oldState.channel || await client.channels.fetch(oldChannelId).catch(() => null);
      if (channel) {
        const room = getOrCreateRoom(channel);
        const remainingMembers = channel.members.filter(m => !m.user.bot && m.id !== member.id);

        console.log(`[ManagedVoice] ${member.user.tag} opuścił kanał #${channel.name}. Pozostało osób: ${remainingMembers.size}`);
        if (isOldDynamic) {
          addAdminLog(`${member.user.tag} opuścił dynamiczny pokój #${channel.name}. Pozostało osób: ${remainingMembers.size}.`);
        }

        if (isOldDynamic && remainingMembers.size === 0) {
          scheduleDynamicPrivateRoomDeletion(channel);
        } else if (remainingMembers.size === 0) {
          await resetManagedRoom(channel);
        } else if (room.ownerId === member.id) {
          const candidates = Array.from(remainingMembers.values());
          const randomNewOwner = candidates[Math.floor(Math.random() * candidates.length)];
          await transferRoomOwnership(channel, randomNewOwner, true);
        } else {
          const ownerMember = room.ownerId ? channel.members.get(room.ownerId) : null;
          await refreshPanelMessage(channel, room, ownerMember);
        }
      }
    }
  } catch (err) {
    console.error('[ManagedVoice] Błąd w handleManagedVoiceStateUpdate:', err.message);
  }
}


// Obsługa interakcji z panelem prywatnego pokoju (Przyciski, Modale, Menu wyboru)

async function handleManagedVoiceInteraction(interaction) {
  const { customId, guild, user, member } = interaction;
  if (!customId || !customId.startsWith('mv_')) return false;

  try {
    const parts = customId.split('_'); // np. ['mv', 'btn', 'vis', channelId] lub ['mv', 'modal', 'rename', channelId]
    const actionType = parts[1]; // 'btn', 'modal', 'select', 'userselect'
    const actionName = parts[2]; // 'vis', 'lock', 'limit', 'rename', 'status', 'mute', 'invite', 'kick', 'transfer', 'reset'
    const channelId = parts.slice(3).join('_');

    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel || typeof channel.isVoiceBased !== 'function' || !channel.isVoiceBased()) {
      await interaction.reply({ content: 'Nie odnaleziono powiązanego kanału głosowego.', flags: [MessageFlags.Ephemeral] });
      return true;
    }

    const room = getOrCreateRoom(channel);

    // Sprawdzenie uprawnień: Tylko gospodarz lub Administrator serwera
    const isOwner = room.ownerId === user.id;
    const isAdmin = member.permissions.has(PermissionFlagsBits.Administrator);

    if (!isOwner && !isAdmin) {
      await interaction.reply({
        content: `⛔ Tylko obecny **Gospodarz** tego kanału (${room.ownerId ? `<@${room.ownerId}>` : 'Brak'}) lub administrator może zmieniać jego ustawienia!`,
        flags: [MessageFlags.Ephemeral]
      });
      return true;
    }

    const ownerMember = room.ownerId ? (channel.members.get(room.ownerId) || await guild.members.fetch(room.ownerId).catch(() => null)) : null;

    const limitedButtonActions = ['vis', 'lock', 'mute', 'reset'];
    if (actionType === 'btn' && limitedButtonActions.includes(actionName) && !canRunRoomOperation('settings', channel.id, ROOM_SETTINGS_COOLDOWN_MS)) {
      await interaction.reply({
        content: '⏳ Ustawienia tego pokoju można zmieniać maksymalnie raz na 30 sekund.',
        flags: [MessageFlags.Ephemeral]
      });
      return true;
    }

    if ((actionType === 'select' || actionType === 'userselect') && !canRunRoomOperation('settings', channel.id, ROOM_SETTINGS_COOLDOWN_MS)) {
      await interaction.reply({
        content: '⏳ Ustawienia tego pokoju można zmieniać maksymalnie raz na 30 sekund.',
        flags: [MessageFlags.Ephemeral]
      });
      return true;
    }

    if (actionType === 'btn' && limitedButtonActions.includes(actionName)) {
      await db.incrementBotStat('settings_changes');
    }

    // --- OBSŁUGA PRZYCISKÓW ---
    if (actionType === 'btn') {
      if (actionName === 'vis') {
        await interaction.deferUpdate().catch(() => null);
        room.isPrivate = !room.isPrivate;
        await syncRoomPermissions(channel, room);
        const panel = buildRoomControlPanel(room, ownerMember, channel);
        await interaction.editReply(panel).catch(() => null);
        return true;
      }

      if (actionName === 'lock') {
        await interaction.deferUpdate().catch(() => null);
        room.isLocked = !room.isLocked;
        await syncRoomPermissions(channel, room);
        const panel = buildRoomControlPanel(room, ownerMember, channel);
        await interaction.editReply(panel).catch(() => null);
        return true;
      }

      if (actionName === 'mute') {
        await interaction.deferUpdate().catch(() => null);
        room.isMutedGuests = !room.isMutedGuests;
        
        // Aktywny serwerowy mute / unmute wszystkich obecnych gości
        const guests = channel.members.filter(m => !m.user.bot && m.id !== room.ownerId);
        for (const guest of guests.values()) {
          await guest.voice.setMute(room.isMutedGuests).catch(() => null);
        }

        await syncRoomPermissions(channel, room);
        const panel = buildRoomControlPanel(room, ownerMember, channel);
        await interaction.editReply(panel).catch(() => null);
        return true;
      }

      if (actionName === 'reset') {
        await interaction.deferUpdate().catch(() => null);
        room.isPrivate = false;
        room.isLocked = false;
        room.userLimit = 0;
        room.isMutedGuests = false;
        room.allowedUserIds.clear();
        room.blockedUserIds.clear();

        // Odcisz wszystkich gości
        const guests = channel.members.filter(m => !m.user.bot);
        for (const guest of guests.values()) {
          await guest.voice.setMute(false).catch(() => null);
        }

        await channel.edit({ userLimit: 0 }).catch(() => null);
        await syncRoomPermissions(channel, room);
        const panel = buildRoomControlPanel(room, ownerMember, channel);
        await interaction.editReply(panel).catch(() => null);
        return true;
      }

      if (actionName === 'rename') {
        const modal = new ModalBuilder()
          .setCustomId(`mv_modal_rename_${channelId}`)
          .setTitle('✏️ Zmień nazwę pokoju głosowego');

        const input = new TextInputBuilder()
          .setCustomId('mv_input_name')
          .setLabel('Nowa nazwa kanału')
          .setStyle(TextInputStyle.Short)
          .setPlaceholder('np. 🎮 Pokój graczy')
          .setValue(channel.name)
          .setMaxLength(32)
          .setRequired(true);

        modal.addComponents(new ActionRowBuilder().addComponents(input));
        await interaction.showModal(modal);
        return true;
      }

      if (actionName === 'limit') {
        const modal = new ModalBuilder()
          .setCustomId(`mv_modal_limit_${channelId}`)
          .setTitle('👥 Ustaw limit osób w pokoju');

        const input = new TextInputBuilder()
          .setCustomId('mv_input_limit')
          .setLabel('Limit osób (0 = brak limitu, max 99)')
          .setStyle(TextInputStyle.Short)
          .setPlaceholder('np. 6')
          .setValue(room.userLimit.toString())
          .setMaxLength(2)
          .setRequired(true);

        modal.addComponents(new ActionRowBuilder().addComponents(input));
        await interaction.showModal(modal);
        return true;
      }

      if (actionName === 'status') {
        const modal = new ModalBuilder()
          .setCustomId(`mv_modal_status_${channelId}`)
          .setTitle('💬 Zmień status kanału głosowego');

        const input = new TextInputBuilder()
          .setCustomId('mv_input_status')
          .setLabel('Status pokoju (np. Gramy w CS2)')
          .setStyle(TextInputStyle.Short)
          .setPlaceholder('Wpisz status pokoju...')
          .setMaxLength(500)
          .setRequired(false);

        modal.addComponents(new ActionRowBuilder().addComponents(input));
        await interaction.showModal(modal);
        return true;
      }

      if (actionName === 'invite') {
        const selectMenu = new UserSelectMenuBuilder()
          .setCustomId(`mv_select_invite_${channelId}`)
          .setPlaceholder('🔍 Wybierz gracza z serwera do zaproszenia...')
          .setMinValues(1)
          .setMaxValues(1);

        const row = new ActionRowBuilder().addComponents(selectMenu);
        await interaction.reply({
          content: '➕ **Zaproś znajomego:** Wybierz osobę z serwera, która ma otrzymać pełny wstęp i widoczność pokoju:',
          components: [row],
          flags: [MessageFlags.Ephemeral]
        });
        return true;
      }

      if (actionName === 'kick') {
        const otherMembers = Array.from(channel.members.filter(m => !m.user.bot && m.id !== room.ownerId).values());
        
        if (otherMembers.length > 0) {
          const selectMenu = new StringSelectMenuBuilder()
            .setCustomId(`mv_select_kick_${channelId}`)
            .setPlaceholder('🚫 Wybierz osobę obecną w pokoju do wyrzucenia...')
            .addOptions(
              otherMembers.map(m => ({
                label: m.displayName.substring(0, 25),
                description: `@${m.user.username}`.substring(0, 50),
                value: m.id,
                emoji: '👢'
              }))
            );

          const row = new ActionRowBuilder().addComponents(selectMenu);
          await interaction.reply({
            content: '🚫 **Wyrzucenie z pokoju:** Wybierz osobę obecną w pokoju, którą chcesz natychmiast odłączyć i zablokować:',
            components: [row],
            flags: [MessageFlags.Ephemeral]
          });
        } else {
          // Jeśli nikt inny nie siedzi w pokoju, pozwól zablokować dowolnego użytkownika z serwera
          const selectMenu = new UserSelectMenuBuilder()
            .setCustomId(`mv_userselect_kick_${channelId}`)
            .setPlaceholder('🔍 Wybierz użytkownika z serwera do zablokowania...')
            .setMinValues(1)
            .setMaxValues(1);

          const row = new ActionRowBuilder().addComponents(selectMenu);
          await interaction.reply({
            content: '🚫 **Zablokuj użytkownika:** W pokoju nikogo innego nie ma. Wybierz osobę z serwera, aby zablokować jej wstęp:',
            components: [row],
            flags: [MessageFlags.Ephemeral]
          });
        }
        return true;
      }

      if (actionName === 'transfer') {
        const otherMembers = Array.from(channel.members.filter(m => !m.user.bot && m.id !== room.ownerId).values());
        
        if (otherMembers.length === 0) {
          await interaction.reply({
            content: 'ℹ️ **Jesteś jedyną osobą w tym pokoju!**\nAby przekazać komuś koronę, najpierw zaproś lub poczekaj, aż ktoś wejdzie do Twojego pokoju.',
            flags: [MessageFlags.Ephemeral]
          });
          return true;
        }

        const selectMenu = new StringSelectMenuBuilder()
          .setCustomId(`mv_select_transfer_${channelId}`)
          .setPlaceholder('👑 Wybierz osobę z pokoju, która ma zostać nowym Gospodarzem...')
          .addOptions(
            otherMembers.map(m => ({
              label: m.displayName.substring(0, 25),
              description: `@${m.user.username}`.substring(0, 50),
              value: m.id,
              emoji: '👤'
            }))
          );

        const row = new ActionRowBuilder().addComponents(selectMenu);
        await interaction.reply({
          content: '👑 **Przekaż Koronę:** Wybierz osobę obecną w Twoim pokoju głosowym:',
          components: [row],
          flags: [MessageFlags.Ephemeral]
        });
        return true;
      }
    }

    // --- OBSŁUGA MODALI ---
    if (actionType === 'modal') {
      if (['rename', 'limit', 'status'].includes(actionName)) {
        await db.incrementBotStat('settings_changes');
      }

      if (actionName === 'rename') {
        const newName = interaction.fields.getTextInputValue('mv_input_name').trim();
        if (!newName) {
          await interaction.reply({ content: 'Nazwa nie może być pusta.', flags: [MessageFlags.Ephemeral] });
          return true;
        }

        if (!canRunRoomOperation('rename', channel.id, CHANNEL_RENAME_COOLDOWN_MS)) {
          await interaction.reply({
            content: '⏳ Nazwę tego kanału można zmieniać maksymalnie raz na 2 minuty. Spróbuj później.',
            flags: [MessageFlags.Ephemeral]
          });
          return true;
        }

        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] }).catch(() => null);

        try {
          await channel.edit({ name: newName });
          await refreshPanelMessage(channel, room, ownerMember);
          await interaction.editReply({ content: `✅ Nazwa kanału została zmieniona na: **${newName}**` }).catch(() => null);
        } catch (err) {
          await interaction.editReply({
            content: `⚠️ Nie udało się zmienić nazwy (${err.message}). Bot pozwala zmieniać nazwę maksymalnie raz na 2 minuty.`
          }).catch(() => null);
        }
        return true;
      }

      if (actionName === 'limit') {
        const limitRaw = interaction.fields.getTextInputValue('mv_input_limit').trim();
        const limitNum = parseInt(limitRaw, 10);

        if (isNaN(limitNum) || limitNum < 0 || limitNum > 99) {
          await interaction.reply({ content: 'Podaj poprawną liczbę od 0 do 99 (gdzie 0 to brak limitu).', flags: [MessageFlags.Ephemeral] });
          return true;
        }

        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] }).catch(() => null);

        if (!canRunRoomOperation('settings', channel.id, ROOM_SETTINGS_COOLDOWN_MS)) {
          await interaction.editReply({ content: '⏳ Ustawienia tego pokoju można zmieniać maksymalnie raz na 30 sekund.' }).catch(() => null);
          return true;
        }

        room.userLimit = limitNum;
        try {
          await channel.edit({ userLimit: limitNum });
        } catch (err) {
          console.warn('[ManagedVoice] Błąd ustawiania limitu osób:', err.message);
        }

        await refreshPanelMessage(channel, room, ownerMember);

        await interaction.editReply({
          content: `✅ Limit osób na kanale został ustawiony na: **${limitNum === 0 ? 'Brak limitu' : `${limitNum} osób`}**`
        }).catch(() => null);
        return true;
      }

      if (actionName === 'status') {
        const newStatus = interaction.fields.getTextInputValue('mv_input_status').trim();

        if (!canRunRoomOperation('status', channel.id, CHANNEL_STATUS_COOLDOWN_MS)) {
          await interaction.reply({
            content: '⏳ Status kanału można zmieniać co najwyżej raz na 30 sekund. Spróbuj później.',
            flags: [MessageFlags.Ephemeral]
          });
          return true;
        }

        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] }).catch(() => null);

        await setVoiceChannelStatus(channel, newStatus);
        await refreshPanelMessage(channel, room, ownerMember);
        await interaction.editReply({
          content: `✅ Status głosowy kanału został zaktualizowany na: **${newStatus || '(wyczyszczony)'}**`
        }).catch(() => null);
        return true;
      }
    }

    // --- OBSŁUGA MENU WYBORU (SELECT / USERSELECT) ---
    if (actionType === 'select' || actionType === 'userselect') {
      const targetUserId = interaction.values[0];
      await interaction.deferUpdate().catch(() => null);
      await db.incrementBotStat('settings_changes');

      if (actionName === 'invite') {
        room.allowedUserIds.add(targetUserId);
        room.blockedUserIds.delete(targetUserId);
        await syncRoomPermissions(channel, room);
        await refreshPanelMessage(channel, room, ownerMember);

        await interaction.editReply({
          content: `✅ Pomyślnie nadano dostęp i widoczność dla użytkownika <@${targetUserId}>! Może teraz bez przeszkód dołączyć do Twojego pokoju.`,
          components: []
        }).catch(() => null);
        return true;
      }

      if (actionName === 'kick') {
        if (targetUserId === room.ownerId) {
          await interaction.editReply({
            content: `❌ Nie możesz wyrzucić samego siebie!`,
            components: []
          }).catch(() => null);
          return true;
        }

        room.blockedUserIds.add(targetUserId);
        room.allowedUserIds.delete(targetUserId);
        await syncRoomPermissions(channel, room);
        await refreshPanelMessage(channel, room, ownerMember);

        // Rozłączenie użytkownika z kanału jeśli jest połączony
        const targetMember = channel.members.get(targetUserId);
        if (targetMember && targetMember.voice) {
          await targetMember.voice.disconnect().catch(() => null);
        }

        await interaction.editReply({
          content: `🚫 Użytkownik <@${targetUserId}> został natychmiast wyrzucony i zablokowany przed wejściem na ten kanał.`,
          components: []
        }).catch(() => null);
        return true;
      }

      if (actionName === 'transfer') {
        if (targetUserId === room.ownerId) {
          await interaction.editReply({
            content: `ℹ️ Ten użytkownik jest już Gospodarzem tego pokoju!`,
            components: []
          }).catch(() => null);
          return true;
        }

        const targetMember = channel.members.get(targetUserId) || await guild.members.fetch(targetUserId).catch(() => null);
        if (!targetMember) {
          await interaction.editReply({
            content: `❌ Nie znaleziono wybranego użytkownika.`,
            components: []
          }).catch(() => null);
          return true;
        }

        await transferRoomOwnership(channel, targetMember, false);
        await interaction.editReply({
          content: `👑 Pomyślnie przekazano rolę Gospodarza użytkownikowi <@${targetUserId}>!`,
          components: []
        }).catch(() => null);
        return true;
      }
    }

    return true;
  } catch (err) {
    console.error('[ManagedVoice] Błąd podczas obsługi interakcji:', err);
    return true;
  }
}


// --- REJESTROWANIE CZASU NA KANAŁACH GŁOSOWYCH & OBSŁUGA POKOI PRYWATNYCH ---
client.on('voiceStateUpdate', async (oldState, newState) => {
  // 1. NAJWYŻSZY PRIORYTET: Obsługa prywatnych pokoi głosowych (Claim-to-Own)
  try {
    await handleManagedVoiceStateUpdate(oldState, newState);
  } catch (err) {
    console.error('[ManagedVoice] Błąd w handleManagedVoiceStateUpdate:', err);
  }

  // 2. Rejestrowanie czasu spędzonego na kanałach głosowych w bazie danych
  try {
    const member = newState.member || oldState.member;
    if (!member || member.user.bot) return;

    const userId = member.id;
    const guildId = newState.guild?.id || oldState.guild?.id;

    const joinedChannel = !oldState.channelId && newState.channelId;
    const leftChannel = oldState.channelId && !newState.channelId;
    const switchedChannel = oldState.channelId && newState.channelId && oldState.channelId !== newState.channelId;

    const oldIsAfk = oldState.channelId === AFK_CHANNEL_ID;
    const newIsAfk = newState.channelId === AFK_CHANNEL_ID;

    if (joinedChannel) {
      if (newIsAfk) {
        await db.startAfkSession(userId, guildId).catch(() => null);
        console.log(`[AFK] ${member.user.tag} dołączył do kanału AFK.`);
      } else {
        await db.startVoiceSession(userId, guildId, newState.channelId).catch(() => null);
        console.log(`[Voice] ${member.user.tag} dołączył do kanału głosowego #${newState.channel?.name || newState.channelId}.`);
      }
    } else if (leftChannel) {
      if (oldIsAfk) {
        await db.endAfkSession(userId, guildId).catch(() => null);
        console.log(`[AFK] ${member.user.tag} opuścił kanał AFK.`);
      } else {
        await db.endVoiceSession(userId, guildId).catch(() => null);
        await checkAndNotifyWeeklyMilestones(userId, guildId).catch(() => null);
        console.log(`[Voice] ${member.user.tag} opuścił kanał głosowy.`);
      }
    } else if (switchedChannel) {
      if (oldIsAfk) {
        await db.endAfkSession(userId, guildId).catch(() => null);
      } else {
        await db.endVoiceSession(userId, guildId).catch(() => null);
        await checkAndNotifyWeeklyMilestones(userId, guildId).catch(() => null);
      }

      if (newIsAfk) {
        await db.startAfkSession(userId, guildId).catch(() => null);
        console.log(`[AFK] ${member.user.tag} został przeniesiony na kanał AFK.`);
      } else {
        await db.startVoiceSession(userId, guildId, newState.channelId).catch(() => null);
        console.log(`[Voice] ${member.user.tag} zmienił kanał na #${newState.channel?.name || newState.channelId}.`);
      }
    }
  } catch (err) {
    console.error('Błąd w rejestracji czasu głosu:', err.message);
  }
});

client.on('channelUpdate', async (oldChannel, newChannel) => {
  try {
    if (newChannel.id === PRIVATE_ROOM_ENTRY_CHANNEL_ID) {
      await ensureEntryChannel(newChannel, false);
      return;
    }

    const roomData = dynamicPrivateRooms.get(newChannel.id);
    if (!roomData || roomData.createdByBot !== true) return;
    if (newChannel.parentId === PRIVATE_ROOM_CATEGORY_ID) return;
    if (!canRunRoomOperation('restore', newChannel.id, DYNAMIC_ROOM_RESTORE_COOLDOWN_MS)) {
      scheduleDynamicPrivateRoomRestore(newChannel.id);
      return;
    }

    try {
      await newChannel.edit({
        parent: PRIVATE_ROOM_CATEGORY_ID,
        position: roomData.originalPosition
      }, 'Przywrócenie dynamicznego pokoju do bezpiecznej kategorii');
      addAdminLog(`Przywrócono pokój #${newChannel.name} (${newChannel.id}) do kategorii po ręcznym przeniesieniu.`);
    } catch (err) {
      scheduleDynamicPrivateRoomRestore(newChannel.id);
      throw err;
    }
  } catch (err) {
    addAdminLog(`Nie udało się przywrócić przeniesionego pokoju (${newChannel?.id || 'brak ID'}): ${err.message}`);
    console.warn('[DynamicVoice] Nie udało się przywrócić kategorii pokoju:', err.message);
  }
});

client.on('channelDelete', (channel) => {
  const roomData = dynamicPrivateRooms.get(channel.id);
  if (!roomData) return;

  dynamicPrivateRooms.delete(channel.id);
  if (userPrivateRooms.get(roomData.createdForUserId) === channel.id) {
    userPrivateRooms.delete(roomData.createdForUserId);
  }
  managedRooms.delete(channel.id);
  addAdminLog(`Kanał dynamicznego pokoju #${channel.name} (${channel.id}) został usunięty ręcznie lub przez Discorda.`);
});

// Automatyczne usuwanie wiadomości tekstowych użytkowników na czacie kanału zarządzanego (czat tylko dla panelu)
client.on('messageCreate', async (message) => {
  try {
    if (message.author.bot) return;

    if (message.channel?.isDMBased()) {
      if (message.author.id !== ADMIN_USER_ID || message.content.trim().toLowerCase() !== 'adminlog') return;

      await sendAdminLogs(message.author);
      return;
    }

    if (message.content.trim().toLowerCase() === '!ping') {
      const sent = await message.reply('🏓 Sprawdzanie pingu...').catch(() => null);
      if (sent) {
        const botLatency = sent.createdTimestamp - message.createdTimestamp;
        const apiPing = Math.round(client.ws.ping);
        await sent.edit(
          `🏓 **Pong!** Bot działa poprawnie ✅\n` +
          `• **Ping bota:** \`${botLatency} ms\`\n` +
          `• **Ping serwera Discord (API):** \`${apiPing} ms\``
        ).catch(() => null);
      }
      return;
    }

    if (message.author.id === ADMIN_USER_ID && message.content.trim().toLowerCase() === '!adminlog') {
      await message.delete().catch(() => null);
      await sendAdminLogs(message.channel);
      return;
    }

    if (message.author.id === ADMIN_USER_ID) {
      const trimmed = message.content.trim();
      const lower = trimmed.toLowerCase();
      if (lower === '!stop50h' || lower === '!start50h') {
        await message.delete().catch(() => null);
        isWeeklyMilestonesEnabled = lower === '!start50h';
        await message.channel.send(
          isWeeklyMilestonesEnabled
            ? '✅ Powiadomienia tygodniowe (50h / 100h) zostały **WŁĄCZONE**.'
            : '🛑 Powiadomienia tygodniowe (50h / 100h) zostały **WYŁĄCZONE**.'
        ).catch(() => null);
        return;
      }
      if (lower.startsWith('!test50h') || lower.startsWith('!test100h')) {
        await message.delete().catch(() => null);
        const is100 = lower.startsWith('!test100h');
        const arg = trimmed.replace(/^!test(?:50|100)h\s*/i, '').trim();

        let targetMember = message.mentions.members?.first() || null;
        if (!targetMember && arg && message.guild) {
          const members = await message.guild.members.fetch({ query: arg, limit: 5 }).catch(() => null);
          targetMember = members?.first() || null;
        }
        if (!targetMember) {
          targetMember = message.member;
        }

        const displayName = targetMember?.displayName || arg || message.author.username;
        const avatarUrl = targetMember?.displayAvatarURL({ dynamic: true }) || message.author.displayAvatarURL({ dynamic: true });
        const testMs = (is100 ? 100 : 50) * 60 * 60 * 1000;

        const embed = new EmbedBuilder()
          .setColor(is100 ? '#9B59B6' : '#F39C12')
          .setTitle(is100 ? '👑 100 GODZIN W TYM TYGODNIU!' : '🔥 50 GODZIN W TYM TYGODNIU!')
          .setDescription(
            is100
              ? `**${displayName}** dobił(a) właśnie do **100 godzin** na kanałach głosowych w tym tygodniu!`
              : `**${displayName}** właśnie przekroczył(a) **50 godzin** na kanałach głosowych w tym tygodniu!`
          )
          .setThumbnail(avatarUrl)
          .setFooter({ text: `Czas w tym tygodniu: ${formatDuration(testMs)} • Ekipa Remontowa` })
          .setTimestamp();

        await message.channel.send({ embeds: [embed] }).catch(() => null);
        return;
      }
    }

    const managedIds = getManagedVoiceChannelIds();
    if (managedIds.includes(message.channelId) || dynamicPrivateRooms.has(message.channelId)) {
      await message.delete().catch(() => null);
    }
  } catch (err) {
    // Ignoruj błędy
  }
});

// --- OBSŁUGA INTERAKCJI (KOMEND SLASH, PRZYCISKÓW, MODALI, MENU) ---
client.on('interactionCreate', async (interaction) => {
  try {
    // 1. OBSŁUGA INTERAKCJI POKOJU PRYWATNEGO (Przycisk, Modal, SelectMenu)
    const isManagedVoice = await handleManagedVoiceInteraction(interaction);
    if (isManagedVoice) return;

    // 2. OBSŁUGA PRZYCISKÓW PAGINACJI LEADERBOARD
    if (interaction.isButton()) {
      const { customId, guildId } = interaction;
      if (customId.startsWith('lb_prev_') || customId.startsWith('lb_next_')) {
        const parts = customId.split('_'); // ['lb', 'prev'/'next', period, page]
        const direction = parts[1];
        const period = parts[2];
        let currentPage = parseInt(parts[3], 10) || 1;

        const newPage = direction === 'prev' ? Math.max(1, currentPage - 1) : currentPage + 1;
        const view = await buildLeaderboardView(guildId, period, newPage);

        return await interaction.update(view);
      }
      return;
    }

    if (!interaction.isChatInputCommand()) return;

    const { commandName, options, guildId, user } = interaction;

    // --- KOMENDA /profile ---
    if (commandName === 'profile') {
      await interaction.deferReply();

      const targetUser = options.getUser('uzytkownik') || user;
      const member = interaction.guild?.members.cache.get(targetUser.id) || await interaction.guild?.members.fetch(targetUser.id).catch(() => null);
      
      const stats = await db.getUserStats(targetUser.id, guildId);

      let voiceStatus = '⚪ **Status:** Poza kanałem głosowym';
      if (stats.activeSession) {
        const channelMention = stats.activeSession.channel_id ? `<#${stats.activeSession.channel_id}>` : 'kanał głosowy';
        const joinUnix = Math.floor(stats.activeSession.join_time / 1000);
        const currentSessionDuration = Date.now() - stats.activeSession.join_time;
        voiceStatus = 
          `🟢 **Status:** Na kanale ${channelMention}\n` +
          `⏱️ **Bieżąca sesja:** od **<t:${joinUnix}:t>** (<t:${joinUnix}:R>) • trwa: **${formatDuration(currentSessionDuration)}**`;
      }

      const formatRank = (r) => (r ? `#${r}` : '-');

      const embed = new EmbedBuilder()
        .setColor(member?.displayHexColor && member.displayHexColor !== '#000000' ? member.displayHexColor : '#5865F2')
        .setAuthor({ 
          name: `Profil Aktywności: ${targetUser.username}`, 
          iconURL: targetUser.displayAvatarURL({ dynamic: true }) 
        })
        .setThumbnail(targetUser.displayAvatarURL({ dynamic: true, size: 256 }))
        .setDescription(
          `${voiceStatus}\n\n` +
          `📊 **Statystyki czasu spędzonego na rozmowach:**`
        )
        .addFields(
          {
            name: '📅 Dzisiaj',
            value: `⏱️ **${formatDuration(stats.today)}**\n🏆 Pozycja: **${formatRank(stats.ranks.today)}**`,
            inline: true
          },
          {
            name: '📆 Ten tydzień',
            value: `⏱️ **${formatDuration(stats.week)}**\n🏆 Pozycja: **${formatRank(stats.ranks.week)}**`,
            inline: true
          },
          {
            name: '🗓️ Ten miesiąc',
            value: `⏱️ **${formatDuration(stats.month)}**\n🏆 Pozycja: **${formatRank(stats.ranks.month)}**`,
            inline: true
          },
          {
            name: '🏆 Łącznie (od 25.06.2026)',
            value: `⏱️ **${formatDuration(stats.total)}**\n🥇 Pozycja w rankingu: **${formatRank(stats.ranks.total)}**`,
            inline: false
          }
        )
        .setFooter({ text: 'Ekipa Remontowa Bot • Czas liczony od 25.06.2026 • Europe/Warsaw' })
        .setTimestamp();

      if (member?.joinedTimestamp) {
        const joinedUnix = Math.floor(member.joinedTimestamp / 1000);
        embed.addFields({
          name: '🛡️ Informacje o użytkowniku',
          value: `Dołączył(a) na serwer: <t:${joinedUnix}:D> (<t:${joinedUnix}:R>)`,
          inline: false
        });
      }

      return await interaction.editReply({ embeds: [embed] });
    }

    // --- KOMENDA /time ---
    if (commandName === 'time') {
      await interaction.deferReply();

      const targetUser = options.getUser('uzytkownik') || user;
      const period = options.getString('okres') || 'all';
      
      if (period === 'all') {
        const stats = await db.getUserStats(targetUser.id, guildId);
        let liveInfo = '';
        if (stats.activeSession) {
          const joinUnix = Math.floor(stats.activeSession.join_time / 1000);
          const dur = Date.now() - stats.activeSession.join_time;
          liveInfo = `\n🟢 **Aktywny na kanale:** od <t:${joinUnix}:t> (trwa: ${formatDuration(dur)})\n`;
        }

        const embed = new EmbedBuilder()
          .setColor('#43b581')
          .setTitle(`🎙️ Czas na kanałach głosowych — ${targetUser.username}`)
          .setThumbnail(targetUser.displayAvatarURL({ dynamic: true }))
          .setDescription(
            `⏱️ **Łączny czas (od 25.06.2026):** \`${formatDuration(stats.total)}\`${liveInfo}\n` +
            `📅 **Dzisiaj:** ${formatDuration(stats.today)}\n` +
            `📆 **Ten tydzień:** ${formatDuration(stats.week)}\n` +
            `🗓️ **Ten miesiąc:** ${formatDuration(stats.month)}`
          )
          .setFooter({ text: 'Czas liczony od 25.06.2026 • Użyj /profile aby zobaczyć pozycje w rankingu.' })
          .setTimestamp();

        return await interaction.editReply({ embeds: [embed] });
      } else {
        const timeMs = await db.getUserPeriodTime(targetUser.id, guildId, period);
        const rank = await db.getUserRank(targetUser.id, guildId, period);
        const periodLabel = getPeriodLabel(period);
        const activeSession = await db.getActiveSession(targetUser.id, guildId);
        let liveInfo = '';
        if (activeSession) {
          const joinUnix = Math.floor(activeSession.join_time / 1000);
          const dur = Date.now() - activeSession.join_time;
          liveInfo = `\n🟢 **Aktywny na kanale:** od <t:${joinUnix}:t> (trwa: ${formatDuration(dur)})\n`;
        }

        const embed = new EmbedBuilder()
          .setColor('#43b581')
          .setTitle(`🎙️ Czas na kanałach głosowych — ${targetUser.username}`)
          .setThumbnail(targetUser.displayAvatarURL({ dynamic: true }))
          .setDescription(
            `**Okres:** ${periodLabel}\n\n` +
            `⏱️ **Spędzony czas:**\n` +
            '```ansi\n\u001b[1;36m' + formatDuration(timeMs) + '\u001b[0m\n```' +
            (rank ? `🏆 **Pozycja w rankingu:** #${rank}\n` : '') +
            liveInfo
          )
          .setTimestamp();

        return await interaction.editReply({ embeds: [embed] });
      }
    }

    // --- DEDYKOWANA KOMENDA /daily ---
    if (commandName === 'daily') {
      try {
        await interaction.deferReply();
      } catch (error) {
        if (error.code === 10062 || error.code === 40060) return;
        throw error;
      }
      const targetUser = options.getUser('uzytkownik') || user;
      const timeMs = await db.getUserPeriodTime(targetUser.id, guildId, 'today');
      const rank = await db.getUserRank(targetUser.id, guildId, 'today');
      const activeSession = await db.getActiveSession(targetUser.id, guildId);
      let liveInfo = '';
      if (activeSession) {
        const joinUnix = Math.floor(activeSession.join_time / 1000);
        const dur = Date.now() - activeSession.join_time;
        liveInfo = `\n🟢 **Aktywny na kanale:** od <t:${joinUnix}:t> (trwa: ${formatDuration(dur)})\n`;
      }

      const embed = new EmbedBuilder()
        .setColor('#faa61a')
        .setTitle(`📅 Czas dzisiejszy — ${targetUser.username}`)
        .setThumbnail(targetUser.displayAvatarURL({ dynamic: true }))
        .setDescription(
          `Spędzony czas dzisiaj:\n` +
          '```ansi\n\u001b[1;33m' + formatDuration(timeMs) + '\u001b[0m\n```' +
          `🏆 **Pozycja w dzisiejszym rankingu:** ${rank ? `#${rank}` : 'Brak danych'}\n` +
          liveInfo
        )
        .setFooter({ text: 'Ekipa Remontowa Bot • Czas resetuje się codziennie o 00:00' })
        .setTimestamp();

      return await interaction.editReply({ embeds: [embed] });
    }

    // --- DEDYKOWANA KOMENDA /weekly ---
    if (commandName === 'weekly') {
      await interaction.deferReply();
      const targetUser = options.getUser('uzytkownik') || user;
      const timeMs = await db.getUserPeriodTime(targetUser.id, guildId, 'week');
      const rank = await db.getUserRank(targetUser.id, guildId, 'week');
      const activeSession = await db.getActiveSession(targetUser.id, guildId);
      let liveInfo = '';
      if (activeSession) {
        const joinUnix = Math.floor(activeSession.join_time / 1000);
        const dur = Date.now() - activeSession.join_time;
        liveInfo = `\n🟢 **Aktywny na kanale:** od <t:${joinUnix}:t> (trwa: ${formatDuration(dur)})\n`;
      }

      const embed = new EmbedBuilder()
        .setColor('#7289da')
        .setTitle(`📆 Czas tygodniowy — ${targetUser.username}`)
        .setThumbnail(targetUser.displayAvatarURL({ dynamic: true }))
        .setDescription(
          `Spędzony czas w bieżącym tygodniu (od poniedziałku):\n` +
          '```ansi\n\u001b[1;34m' + formatDuration(timeMs) + '\u001b[0m\n```' +
          `🏆 **Pozycja w tygodniowym rankingu:** ${rank ? `#${rank}` : 'Brak danych'}\n` +
          liveInfo
        )
        .setFooter({ text: 'Ekipa Remontowa Bot • Czas resetuje się co poniedziałek o 00:00' })
        .setTimestamp();

      return await interaction.editReply({ embeds: [embed] });
    }

    // --- DEDYKOWANA KOMENDA /monthly ---
    if (commandName === 'monthly') {
      await interaction.deferReply();
      const targetUser = options.getUser('uzytkownik') || user;
      const timeMs = await db.getUserPeriodTime(targetUser.id, guildId, 'month');
      const rank = await db.getUserRank(targetUser.id, guildId, 'month');
      const activeSession = await db.getActiveSession(targetUser.id, guildId);
      let liveInfo = '';
      if (activeSession) {
        const joinUnix = Math.floor(activeSession.join_time / 1000);
        const dur = Date.now() - activeSession.join_time;
        liveInfo = `\n🟢 **Aktywny na kanale:** od <t:${joinUnix}:t> (trwa: ${formatDuration(dur)})\n`;
      }

      const embed = new EmbedBuilder()
        .setColor('#eb459e')
        .setTitle(`🗓️ Czas miesięczny — ${targetUser.username}`)
        .setThumbnail(targetUser.displayAvatarURL({ dynamic: true }))
        .setDescription(
          `Spędzony czas w bieżącym miesiącu:\n` +
          '```ansi\n\u001b[1;35m' + formatDuration(timeMs) + '\u001b[0m\n```' +
          `🏆 **Pozycja w miesięcznym rankingu:** ${rank ? `#${rank}` : 'Brak danych'}\n` +
          liveInfo
        )
        .setFooter({ text: 'Ekipa Remontowa Bot • Czas resetuje się 1. dnia każdego miesiąca' })
        .setTimestamp();

      return await interaction.editReply({ embeds: [embed] });
    }

    // --- KOMENDA /leaderboard ---
    if (commandName === 'leaderboard') {
      await interaction.deferReply();

      const period = options.getString('okres') || 'all';
      const page = options.getInteger('strona') || 1;

      const view = await buildLeaderboardView(guildId, period, page);
      return await interaction.editReply(view);
    }

    // --- KOMENDA /afkczasy ---
    if (commandName === 'afkczasy') {
      await interaction.deferReply();

      const targetUser = options.getUser('osoba');
      if (targetUser) {
        const afkMs = await db.getUserAfkTime(targetUser.id, guildId);
        const embed = new EmbedBuilder()
          .setColor('#95A5A6')
          .setTitle('💤 Czas spędzony na kanale AFK')
          .setThumbnail(targetUser.displayAvatarURL({ dynamic: true }))
          .setDescription(
            `👤 **Użytkownik:** ${targetUser}\n` +
            `⏱️ **Łączny czas AFK:** **${formatDuration(afkMs)}**`
          )
          .setFooter({ text: 'Ekipa Remontowa • Statystyki AFK' })
          .setTimestamp();

        return await interaction.editReply({ embeds: [embed] });
      }

      const topAfk = await db.getAfkLeaderboard(guildId, 10);
      const embed = new EmbedBuilder()
        .setColor('#95A5A6')
        .setTitle('💤 Ranking czasu na kanale AFK (TOP 10)')
        .setDescription(
          topAfk.length === 0
            ? '*Nikt jeszcze nie ma zapisanego czasu na kanale AFK.*'
            : topAfk.map((row, index) => {
                const rank = index + 1;
                const badge = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : `**#${rank}**`;
                return `${badge} <@${row.user_id}> — **${formatDuration(row.total_time)}**`;
              }).join('\n\n')
        )
        .setFooter({ text: 'Ekipa Remontowa • Statystyki AFK' })
        .setTimestamp();

      return await interaction.editReply({ embeds: [embed] });
    }

    // --- KOMENDA /czasyz ---
    if (commandName === 'czasyz') {
      await interaction.deferReply();

      const year = options.getInteger('rok', true);
      const targetUser = options.getUser('uzytkownik');
      const page = options.getInteger('strona') || 1;
      const period = `year:${year}`;

      if (targetUser) {
        const totalMs = await db.getUserPeriodTime(targetUser.id, guildId, period);
        const rank = totalMs > 0 ? await db.getUserRank(targetUser.id, guildId, period) : null;

        const embed = new EmbedBuilder()
          .setColor('#5865F2')
          .setTitle(`📅 Czas na kanałach głosowych — Rok ${year}`)
          .setThumbnail(targetUser.displayAvatarURL({ dynamic: true }))
          .setDescription(
            `👤 **Użytkownik:** ${targetUser}\n` +
            `⏱️ **Łączny czas w ${year}:** **${formatDuration(totalMs)}**\n` +
            `🏅 **Miejsce w rankingu (${year}):** ${rank ? `#${rank}` : 'Brak w rankingu'}`
          )
          .setFooter({ text: 'Ekipa Remontowa • Archiwum roczne' })
          .setTimestamp();

        return await interaction.editReply({ embeds: [embed] });
      }

      const view = await buildLeaderboardView(guildId, period, page);
      return await interaction.editReply(view);
    }

    // --- KOMENDA /afkczasy ---
    if (commandName === 'afkczasy') {
      await interaction.deferReply();

      const targetUser = options.getUser('osoba');
      if (targetUser) {
        const afkMs = await db.getUserAfkTime(targetUser.id, guildId);
        const embed = new EmbedBuilder()
          .setColor('#95A5A6')
          .setTitle('💤 Czas spędzony na kanale AFK')
          .setThumbnail(targetUser.displayAvatarURL({ dynamic: true }))
          .setDescription(
            `👤 **Użytkownik:** ${targetUser}\n` +
            `⏱️ **Łączny czas AFK:** **${formatDuration(afkMs)}**`
          )
          .setFooter({ text: 'Ekipa Remontowa • Statystyki AFK' })
          .setTimestamp();

        return await interaction.editReply({ embeds: [embed] });
      }

      const topAfk = await db.getAfkLeaderboard(guildId, 10);
      const embed = new EmbedBuilder()
        .setColor('#95A5A6')
        .setTitle('💤 Ranking czasu na kanale AFK (TOP 10)')
        .setDescription(
          topAfk.length === 0
            ? '*Nikt jeszcze nie ma zapisanego czasu na kanale AFK.*'
            : topAfk.map((row, index) => {
                const rank = index + 1;
                const badge = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : `**#${rank}**`;
                return `${badge} <@${row.user_id}> — **${formatDuration(row.total_time)}**`;
              }).join('\n\n')
        )
        .setFooter({ text: 'Ekipa Remontowa • Statystyki AFK' })
        .setTimestamp();

      return await interaction.editReply({ embeds: [embed] });
    }

    // --- POMOCNICZE METODY DO CZYSZENIA WIADOMOŚCI ---
    async function fetchManyMessages(channel, limit) {
      let allMessages = [];
      let lastId = null;
      
      while (allMessages.length < limit) {
        const fetchLimit = Math.min(100, limit - allMessages.length);
        const options = { limit: fetchLimit };
        if (lastId) {
          options.before = lastId;
        }
        
        const fetched = await channel.messages.fetch(options);
        if (fetched.size === 0) break;
        
        allMessages.push(...fetched.values());
        lastId = fetched.last().id;
        
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      
      return allMessages;
    }

    function chunkArray(array, size) {
      const chunks = [];
      for (let i = 0; i < array.length; i += size) {
        chunks.push(array.slice(i, i + size));
      }
      return chunks;
    }

    if (commandName === 'clear') {
      if (!interaction.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
        return await interaction.reply({ 
          content: 'Nie masz uprawnień do zarządzania wiadomościami.', 
          flags: [MessageFlags.Ephemeral]
        });
      }

      if (activeClearChannels.has(interaction.channelId)) {
        return await interaction.reply({
          content: 'Na tym kanale trwa już proces powolnego czyszczenia wiadomości. Użyj komendy `/stop`, aby go przerwać.',
          flags: [MessageFlags.Ephemeral]
        });
      }

      const amount = options.getInteger('ilosc');
      const deleteOld = options.getBoolean('usun_bardzo_stare') !== false;
      const delaySeconds = options.getInteger('opoznienie_sekundy') || 2;
      const olderThanMinutes = options.getInteger('starsze_niz_minuty');
      await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });

      activeClearChannels.add(interaction.channelId);

      try {
        const fetchLimit = Math.max(100, amount);
        await interaction.editReply(`Pobieranie wiadomości z kanału (skanowanie ostatnich ${fetchLimit})...`);
        
        let messages = await fetchManyMessages(interaction.channel, fetchLimit);
        const now = Date.now();

        if (olderThanMinutes !== null && olderThanMinutes !== undefined) {
          const minAgeMs = olderThanMinutes * 60 * 1000;
          messages = messages.filter(msg => (now - msg.createdAt.getTime()) > minAgeMs);
        }

        messages.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

        const messagesToDelete = messages.slice(0, amount);
        const totalMessagesToProcess = messagesToDelete.length;

        if (totalMessagesToProcess === 0) {
          activeClearChannels.delete(interaction.channelId);
          return await interaction.editReply('Nie znaleziono wiadomości spełniających Twoje kryteria do usunięcia na tym kanale.');
        }

        const youngMessages = messagesToDelete.filter(msg => {
          const age = now - msg.createdAt.getTime();
          return age < 14 * 24 * 60 * 60 * 1000 && !msg.pinned;
        });

        let totalDeleted = 0;
        
        if (youngMessages.length > 0) {
          await interaction.editReply(`Znaleziono **${youngMessages.length}** starszych wiadomości (ale młodszych niż 14 dni). Rozpoczynam usuwanie hurtowe...`);
          const youngChunks = chunkArray(youngMessages, 100);
          for (const chunk of youngChunks) {
            if (!activeClearChannels.has(interaction.channelId)) {
              break;
            }
            const deleted = await interaction.channel.bulkDelete(chunk, true);
            totalDeleted += deleted.size;
            await new Promise(resolve => setTimeout(resolve, 1000));
          }
        }

        const oldMessages = messagesToDelete.filter(msg => {
          const age = now - msg.createdAt.getTime();
          const isAlreadyDeleted = youngMessages.some(ym => ym.id === msg.id);
          return age >= 14 * 24 * 60 * 60 * 1000 && !msg.pinned && !isAlreadyDeleted;
        });

        if (deleteOld && oldMessages.length > 0 && activeClearChannels.has(interaction.channelId)) {
          await interaction.editReply(`Pomyślnie usunięto **${totalDeleted}** wiadomości. Rozpoczynam powolne usuwanie **${oldMessages.length}** wiadomości starszych niż 14 dni z opóźnieniem **${delaySeconds} sek.** między każdą z nich...`);
          
          for (const msg of oldMessages) {
            if (!activeClearChannels.has(interaction.channelId)) {
              break;
            }
            try {
              await msg.delete();
              totalDeleted++;
              if (totalDeleted % 5 === 0 || totalDeleted === totalMessagesToProcess) {
                await interaction.editReply(`Trwa usuwanie starych wiadomości... Postęp: **${totalDeleted}** z **${totalMessagesToProcess}** (co ${delaySeconds} sek.).`);
              }
              await new Promise(resolve => setTimeout(resolve, delaySeconds * 1000));
            } catch (err) {
              if (err.code === 10008 || err.message.includes('Unknown Message')) {
                // ignoruj
              } else {
                console.error('Błąd podczas usuwania pojedynczej wiadomości:', err.message);
              }
            }
          }
        }

        if (totalDeleted > 0) {
          await db.incrementDeletedMessages(totalDeleted);
        }
        
        const wasAborted = !activeClearChannels.has(interaction.channelId);

        const embed = new EmbedBuilder()
          .setColor(wasAborted ? '#f04747' : '#43b581')
          .setTitle(wasAborted ? '⚠️ Czyszczenie przerwane' : '🗑️ Usuwanie zakończone')
          .setDescription(wasAborted 
            ? `Proces czyszczenia został zatrzymany przez administratora. Usunięto łącznie **${totalDeleted}** wiadomości.`
            : `Pomyślnie usunięto **${totalDeleted}** z **${totalMessagesToProcess}** przeanalizowanych wiadomości z tego kanału.`)
          .setFooter({ text: 'Statystyki usuniętych wiadomości zostały zaktualizowane.' });

        await interaction.editReply({ content: null, embeds: [embed] });
      } catch (error) {
        console.error('Błąd podczas usuwania wiadomości:', error.message);
        await interaction.editReply({ content: 'Wystąpił błąd podczas usuwania wiadomości. Upewnij się, że bot ma odpowiednie uprawnienia.', embeds: [] });
      } finally {
        activeClearChannels.delete(interaction.channelId);
      }
    }

    if (commandName === 'stop') {
      if (!interaction.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
        return await interaction.reply({ 
          content: 'Nie masz uprawnień do zatrzymywania czyszczenia.', 
          flags: [MessageFlags.Ephemeral]
        });
      }

      if (activeClearChannels.has(interaction.channelId)) {
        activeClearChannels.delete(interaction.channelId);
        return await interaction.reply({ 
          content: '⚙️ Otrzymałem żądanie zatrzymania czyszczenia. Proces zostanie zatrzymany w ciągu kilku sekund.', 
          flags: [MessageFlags.Ephemeral]
        });
      } else {
        return await interaction.reply({ 
          content: 'Na tym kanale nie trwa obecnie żadne powolne usuwanie wiadomości.', 
          flags: [MessageFlags.Ephemeral]
        });
      }
    }

    if (commandName === 'autoclean') {
      if (!interaction.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
        return await interaction.reply({ 
          content: 'Nie masz uprawnień do zmiany statusu automatycznego czyszczenia.', 
          flags: [MessageFlags.Ephemeral]
        });
      }

      const status = options.getBoolean('status');
      isAutoCleanEnabled = status;

      const embed = new EmbedBuilder()
        .setColor(status ? '#43b581' : '#f04747')
        .setTitle('⚙️ Automatyczne czyszczenie kanału')
        .setDescription(`Automatyczne czyszczenie kanału zostało **${status ? 'WŁĄCZONE' : 'WYŁĄCZONE'}**.`);

      return await interaction.reply({ embeds: [embed] });
    }
  } catch (error) {
    console.error('❌ Nieoczekiwany błąd podczas obsługi interakcji:', error);
    const errorMsg = '⚠️ Wystąpił błąd podczas wykonywania tej komendy. Spróbuj ponownie.';
    if (interaction.isRepliable()) {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content: errorMsg, embeds: [], components: [] }).catch(() => null);
      } else {
        await interaction.reply({ content: errorMsg, flags: [MessageFlags.Ephemeral] }).catch(() => null);
      }
    }
  }
});

// Reakcja na nowe wiadomości w celu natychmiastowego zaplanowania/czyszczenia kanału
client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  const cleanChannelId = process.env.CLEAN_CHANNEL_ID;
  if (message.channelId === cleanChannelId) {
    const lifetimeMinutes = parseInt(process.env.MESSAGE_LIFETIME_MINUTES || '60', 10);
    cleanChannel(cleanChannelId, lifetimeMinutes);
  }
});

// --- AUTOMATYCZNE USUWANIE WIADOMOŚCI ---
let autoCleanTimeout = null;
let isCleanChannelRunning = false;
let shouldReRunClean = false;

function startAutoCleanLoop() {
  const cleanChannelId = process.env.CLEAN_CHANNEL_ID;
  const lifetimeMinutes = parseInt(process.env.MESSAGE_LIFETIME_MINUTES || '60', 10);

  if (!cleanChannelId || cleanChannelId === 'twoje_channel_id_tutaj') {
    console.log('[AutoClean] Automatyczne usuwanie wiadomości nie zostało skonfigurowane (brak poprawnego CLEAN_CHANNEL_ID).');
    return;
  }

  console.log(`[AutoClean] Uruchomiono inteligentne czyszczenie kanału ${cleanChannelId}. Czas życia wiadomości: ${lifetimeMinutes} min.`);

  setTimeout(() => cleanChannel(cleanChannelId, lifetimeMinutes), 10000);

  setInterval(() => {
    cleanChannel(cleanChannelId, lifetimeMinutes);
  }, 15 * 60 * 1000);
}

async function cleanChannel(channelId, lifetimeMinutes) {
  if (isCleanChannelRunning) {
    shouldReRunClean = true;
    return;
  }
  isCleanChannelRunning = true;

  try {
    if (!isAutoCleanEnabled) {
      return;
    }

    const channel = await client.channels.fetch(channelId);
    if (!channel || !channel.isTextBased()) {
      return;
    }

    const messages = await channel.messages.fetch({ limit: 100 });
    const now = Date.now();
    const lifetimeMs = lifetimeMinutes * 60 * 1000;
    const keepCount = parseInt(process.env.KEEP_NEWEST_COUNT || '3', 10);
    const delaySeconds = parseInt(process.env.AUTOCLEAN_DELAY_SECONDS || '2', 10);

    const sortedMessages = [...messages.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const candidateMessages = sortedMessages.slice(keepCount);

    const toDeleteNow = [];
    const toDeleteLater = [];

    for (const msg of candidateMessages) {
      if (msg.pinned) continue;
      const age = now - msg.createdAt.getTime();
      if (age >= lifetimeMs) {
        toDeleteNow.push(msg);
      } else {
        toDeleteLater.push(msg);
      }
    }

    // 1. USUWANIE WIADOMOŚCI PRZETERMINOWANYCH
    if (toDeleteNow.length > 0) {
      console.log(`[AutoClean] Znaleziono ${toDeleteNow.length} wiadomości do usunięcia. Uruchamiam powolne usuwanie (co ${delaySeconds} sek.)...`);
      let deletedCount = 0;
      for (const msg of toDeleteNow) {
        if (!isAutoCleanEnabled) break;
        try {
          await msg.delete();
          deletedCount++;
          await new Promise(resolve => setTimeout(resolve, delaySeconds * 1000));
        } catch (err) {
          if (err.code === 10008 || err.message.includes('Unknown Message')) {
            // Ignorujemy cicho
          } else {
            console.error('[AutoClean] Błąd podczas usuwania pojedynczej wiadomości:', err.message);
          }
        }
      }
      if (deletedCount > 0) {
        console.log(`[AutoClean] Pomyślnie usunięto powoli ${deletedCount} wiadomości.`);
        await db.incrementDeletedMessages(deletedCount);
      }
    }

    // 2. DYNAMICZNE PLANOWANIE KOLEJNEGO URUCHOMIENIA
    if (autoCleanTimeout) {
      clearTimeout(autoCleanTimeout);
      autoCleanTimeout = null;
    }

    if (toDeleteLater.length > 0) {
      toDeleteLater.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      const oldestMsg = toDeleteLater[0];
      const age = now - oldestMsg.createdAt.getTime();
      const remainingMs = lifetimeMs - age;

      const nextRunMs = Math.max(1000, remainingMs + 1500);
      autoCleanTimeout = setTimeout(() => cleanChannel(channelId, lifetimeMinutes), nextRunMs);
    }
  } catch (error) {
    console.error('[AutoClean] Błąd podczas czyszczenia wiadomości:', error.message);
  } finally {
    isCleanChannelRunning = false;
    if (shouldReRunClean) {
      shouldReRunClean = false;
      setTimeout(() => cleanChannel(channelId, lifetimeMinutes), 1000);
    }
  }
}

// Zaloguj bota
const token = process.env.DISCORD_TOKEN;
if (token && token !== 'twoj_token_bota_tutaj') {
  console.log('🔄 Rozpoczynam logowanie do Discord Gateway (Token jest obecny)...');
  client.login(token)
    .then(() => {
      console.log('✅ Połączenie z bramą Discord nawiązane pomyślnie.');
    })
    .catch((err) => {
      console.error('❌ KRYTYCZNY BŁĄD PODCZAS LOGOWANIA DO DISCORDA:', err);
    });
} else {
  console.error('❌ BŁĄD: Brak podanego tokenu bota (DISCORD_TOKEN) w zmiennych środowiskowych! Bot nie został zalogowany.');
}
