import { type LabelDto } from "@shared/index";
import { type LabelObject } from "./libs/types/types";

class LabelEntity {
  private readonly label: LabelObject;

  private constructor(label: LabelObject) {
    this.label = label;
  }

  public static initialize(label: LabelObject): LabelEntity {
    return new LabelEntity(label);
  }

  public toDto(): LabelDto {
    const { color, documentCount, id, name } = this.label;

    return { id, name, color, documentCount };
  }

  public toObject(): LabelObject {
    return this.label;
  }
}

export { LabelEntity };
