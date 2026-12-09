import {
  defineTable,
  id,
  integer,
  refUser,
  timestamp,
  varchar,
} from "@termix-ssh/plugin-sdk/db";

// Maps a NetBird peer to the Termix host this user imported. The host itself
// lives in Termix; this row is only the link so a later sync updates that host.
export const links = defineTable(
  "links",
  {
    id: id(),
    userId: refUser(),
    peerId: varchar(255).notNull(),
    hostId: integer().notNull(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp().notNull().defaultNow(),
  },
  {
    indexes: [
      {
        name: "idx_p_netbird_links_user_id",
        columns: ["userId"],
      },
      {
        name: "idx_p_netbird_links_user_peer",
        columns: ["userId", "peerId"],
        unique: true,
      },
    ],
  },
);

export const tables = [links];
