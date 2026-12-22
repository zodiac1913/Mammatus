import postgres from "postgres";

const connectionString =
  process.env.DATABASE_URL || "postgres://mammatus:mammatus@localhost:5432/mammatus";

export const db = postgres(connectionString, {
  max: 20,
  idle_timeout: 20,
  connect_timeout: 10,
});
