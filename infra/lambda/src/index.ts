import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";

import { createHandler } from "./http.ts";
import { EXTENSION_TIME_INDEX } from "./query.ts";
import { DynamoCallStore } from "./store.ts";

type Handler = (event: APIGatewayProxyEventV2) => Promise<APIGatewayProxyStructuredResultV2>;

let cached: Handler | undefined;

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    if (!cached) {
      const tableName = process.env.TABLE_NAME;
      if (!tableName) return internalError();
      const indexName = process.env.EXTENSION_TIME_INDEX || EXTENSION_TIME_INDEX;
      const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
        marshallOptions: { removeUndefinedValues: true },
      });
      cached = createHandler({ store: new DynamoCallStore(doc, tableName, indexName) });
    }
    return await cached(event);
  } catch (err) {
    console.error(
      JSON.stringify({
        message: "handler init failed",
        name: err instanceof Error ? err.name : "Error",
      }),
    );
    return internalError();
  }
}

function internalError(): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode: 500,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
    body: JSON.stringify({ error: "Internal error", code: "INTERNAL" }),
  };
}
