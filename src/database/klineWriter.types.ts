interface CreateKlineWriterArgs {
  databaseUrl: string;
  statementTimeoutMs?: number;
}

interface TableNameRow {
  tableName: string | null;
}

export type { CreateKlineWriterArgs, TableNameRow };
