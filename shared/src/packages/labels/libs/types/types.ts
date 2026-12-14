import { type z } from "zod";
import { type LABEL_COLORS, type LabelErrorCode } from "../constants/constants";
import {
  type labelCreate,
  type labelDocuments,
  type labelUpdate,
} from "../validation-schemas/label-request.validation-schema";
import {
  type documentLabel,
  type label,
  type labelList,
} from "../validation-schemas/label-response.validation-schema";

type DocumentLabelDto = z.infer<typeof documentLabel>;
type LabelColor = (typeof LABEL_COLORS)[number];
type LabelCreateRequestDto = z.output<typeof labelCreate>;
type LabelDocumentsRequestDto = z.output<typeof labelDocuments>;
type LabelDto = z.infer<typeof label>;
type LabelErrorCodeValue = (typeof LabelErrorCode)[keyof typeof LabelErrorCode];
type LabelListResponseDto = z.infer<typeof labelList>;
type LabelUpdateRequestDto = z.output<typeof labelUpdate>;

export {
  type DocumentLabelDto,
  type LabelColor,
  type LabelCreateRequestDto,
  type LabelDocumentsRequestDto,
  type LabelDto,
  type LabelErrorCodeValue,
  type LabelListResponseDto,
  type LabelUpdateRequestDto,
};
