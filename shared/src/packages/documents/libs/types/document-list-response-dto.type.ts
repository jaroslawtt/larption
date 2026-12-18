import { type z } from "zod";
import {
  type documentListResponse,
  type documentMembers,
  type documentSnippet,
  type documentSummary,
} from "../validation-schemas/document-list-response.validation-schema";

type DocumentListResponseDto = z.infer<typeof documentListResponse>;

type DocumentSummaryDto = z.infer<typeof documentSummary>;

type DocumentSnippetDto = z.infer<typeof documentSnippet>;

type DocumentMembersDto = z.infer<typeof documentMembers>;

export {
  type DocumentListResponseDto,
  type DocumentMembersDto,
  type DocumentSnippetDto,
  type DocumentSummaryDto,
};
