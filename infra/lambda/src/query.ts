import type { ListQuery, PageKey } from "./types.ts";

/** GSI used to list calls for one extension in startedAt order. */
export const EXTENSION_TIME_INDEX = "byExtensionAndTime";

export interface DynamoQuery {
  indexName: string;
  keyConditionExpression: string;
  expressionAttributeNames: Record<string, string>;
  expressionAttributeValues: Record<string, string>;
  limit: number;
  scanIndexForward: false;
  exclusiveStartKey?: PageKey;
}

export function buildListQuery(indexName: string, query: ListQuery): DynamoQuery {
  const names: Record<string, string> = { "#extension": "extension" };
  const values: Record<string, string> = { ":extension": query.extension };
  let expression = "#extension = :extension";

  if (query.from && query.to) {
    names["#startedAt"] = "startedAt";
    values[":from"] = query.from;
    values[":to"] = query.to;
    expression += " AND #startedAt BETWEEN :from AND :to";
  } else if (query.from) {
    names["#startedAt"] = "startedAt";
    values[":from"] = query.from;
    expression += " AND #startedAt >= :from";
  } else if (query.to) {
    names["#startedAt"] = "startedAt";
    values[":to"] = query.to;
    expression += " AND #startedAt <= :to";
  }

  const built: DynamoQuery = {
    indexName,
    keyConditionExpression: expression,
    expressionAttributeNames: names,
    expressionAttributeValues: values,
    limit: query.limit,
    scanIndexForward: false,
  };
  if (query.exclusiveStartKey) built.exclusiveStartKey = query.exclusiveStartKey;
  return built;
}
