/**
 * Tests for analyzeActiveRecord relation detection with Yii2 junction modifiers.
 * Mocks getCodeIndex so we can feed fabricated model sources without a real repo.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// Converted tools read through the narrow accessors (ADR-004 stage 2); the helper derives them all
// from this one getCodeIndex stub so the fixture cannot drift between shapes.
vi.mock("../../src/tools/index-tools.js", async () => {
  const { withDerivedIndexAccessors } = await import("../helpers/index-accessors-from-fixture.js");
  return withDerivedIndexAccessors({ getCodeIndex: vi.fn() });
});

import { getCodeIndex } from "../../src/tools/index-tools.js";
import { analyzeActiveRecord } from "../../src/tools/php-tools.js";

function makeClass(name: string, file: string, source: string) {
  return {
    id: `${file}:${name}:1`,
    repo: "test",
    name,
    kind: "class" as const,
    file,
    start_line: 1,
    end_line: 100,
    start_byte: 0,
    end_byte: 0,
    source,
    tokens: [name.toLowerCase()],
  };
}

function makeGetterMethod(name: string, parent: string, file: string, source: string) {
  return {
    id: `${file}:${name}:10`,
    repo: "test",
    name,
    kind: "method" as const,
    file,
    start_line: 10,
    end_line: 15,
    start_byte: 0,
    end_byte: 0,
    source,
    tokens: [name.toLowerCase()],
    parent,
  };
}

describe("analyzeActiveRecord — relation modifier detection (Task 9)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("extracts plain hasOne relation with -> inverseOf() modifier", async () => {
    const cls = makeClass(
      "User",
      "models/User.php",
      `<?php
namespace app\\models;
class User extends ActiveRecord {
    public function getProfile() {
        return $this->hasOne(Profile::class, ['user_id' => 'id'])->inverseOf('user');
    }
}`,
    );
    const getProfile = makeGetterMethod(
      "getProfile",
      cls.id,
      "models/User.php",
      `public function getProfile() {
        return $this->hasOne(Profile::class, ['user_id' => 'id'])->inverseOf('user');
    }`,
    );

    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp",
      symbols: [cls, getProfile],
      files: [{ path: "models/User.php", language: "php", symbol_count: 2, last_modified: 0 }],
      created_at: 0,
      updated_at: 0,
      symbol_count: 2,
      file_count: 1,
    });

    const r = await analyzeActiveRecord("test");
    expect(r.models).toHaveLength(1);
    const profile = r.models[0]!.relations.find((rel) => rel.name === "profile");
    expect(profile).toBeDefined();
    expect(profile!.type).toBe("hasOne"); // inverseOf is decoration, not manyMany
    expect(profile!.target_class).toBe("Profile");
  });

  it("upgrades hasMany to manyMany when ->viaTable() is chained", async () => {
    const cls = makeClass(
      "Post",
      "models/Post.php",
      `<?php
class Post extends ActiveRecord {
    public function getTags() {
        return $this->hasMany(Tag::class, ['id' => 'tag_id'])
            ->viaTable('post_tag', ['post_id' => 'id']);
    }
}`,
    );
    const getter = makeGetterMethod(
      "getTags",
      cls.id,
      "models/Post.php",
      `public function getTags() {
        return $this->hasMany(Tag::class, ['id' => 'tag_id'])
            ->viaTable('post_tag', ['post_id' => 'id']);
    }`,
    );

    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp",
      symbols: [cls, getter],
      files: [{ path: "models/Post.php", language: "php", symbol_count: 2, last_modified: 0 }],
      created_at: 0,
      updated_at: 0,
      symbol_count: 2,
      file_count: 1,
    });

    const r = await analyzeActiveRecord("test");
    const tags = r.models[0]!.relations.find((rel) => rel.name === "tags");
    expect(tags).toBeDefined();
    expect(tags!.type).toBe("manyMany");
    expect(tags!.target_class).toBe("Tag");
  });

  it("detects transitive AR via base class chain (Sprint 3 — uses extends metadata)", async () => {
    // Real-world tgm-panel pattern: User extends BaseUser (aliased import of
    // dektrium\\user\\models\\User), where BaseUser itself extends ActiveRecord.
    // The legacy regex-on-source check would miss this because the local source
    // only contains "extends BaseUser". The structural walk handles it.
    const baseUser = makeClass(
      "BaseUser",
      "vendor/dektrium/user/models/User.php",
      `<?php class BaseUser extends ActiveRecord {}`,
    );
    (baseUser as { extends?: string[] }).extends = ["ActiveRecord"];

    const user = makeClass(
      "User",
      "models/User.php",
      `<?php
namespace app\\models;
use dektrium\\user\\models\\User as BaseUser;
class User extends BaseUser {
    public function getProfile() {
        return $this->hasOne(Profile::class, ['user_id' => 'id']);
    }
}`,
    );
    (user as { extends?: string[] }).extends = ["BaseUser"];

    const getter = makeGetterMethod(
      "getProfile",
      user.id,
      "models/User.php",
      `public function getProfile() { return $this->hasOne(Profile::class, ['user_id' => 'id']); }`,
    );

    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp",
      symbols: [baseUser, user, getter],
      files: [
        { path: "vendor/dektrium/user/models/User.php", language: "php", symbol_count: 1, last_modified: 0 },
        { path: "models/User.php", language: "php", symbol_count: 2, last_modified: 0 },
      ],
      created_at: 0,
      updated_at: 0,
      symbol_count: 3,
      file_count: 2,
    });

    const r = await analyzeActiveRecord("test", { model_name: "User" });
    expect(r.models).toHaveLength(1);
    expect(r.models[0]!.name).toBe("User");
    expect(r.models[0]!.relations).toHaveLength(1);
    expect(r.models[0]!.relations[0]!.name).toBe("profile");
  });

  it("prefers fully-qualified parent resolution over global short-name matches", async () => {
    const nonArBase = makeClass(
      "BaseUser",
      "common/models/BaseUser.php",
      `<?php
namespace common\\models;
class BaseUser extends DTO {}`,
    );
    (nonArBase as { extends?: string[] }).extends = ["DTO"];

    const arBase = makeClass(
      "BaseUser",
      "backend/models/BaseUser.php",
      `<?php
namespace backend\\models;
class BaseUser extends ActiveRecord {}`,
    );
    (arBase as { extends?: string[] }).extends = ["ActiveRecord"];

    const user = makeClass(
      "User",
      "backend/models/User.php",
      `<?php
namespace backend\\models;
class User extends BaseUser {
    public function getProfile() {
        return $this->hasOne(Profile::class, ['user_id' => 'id']);
    }
}`,
    );
    (user as { extends?: string[] }).extends = ["backend\\models\\BaseUser"];

    const getter = makeGetterMethod(
      "getProfile",
      user.id,
      "backend/models/User.php",
      `public function getProfile() { return $this->hasOne(Profile::class, ['user_id' => 'id']); }`,
    );

    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp",
      symbols: [nonArBase, arBase, user, getter],
      files: [
        { path: "common/models/BaseUser.php", language: "php", symbol_count: 1, last_modified: 0 },
        { path: "backend/models/BaseUser.php", language: "php", symbol_count: 1, last_modified: 0 },
        { path: "backend/models/User.php", language: "php", symbol_count: 2, last_modified: 0 },
      ],
      created_at: 0,
      updated_at: 0,
      symbol_count: 4,
      file_count: 3,
    });

    const r = await analyzeActiveRecord("test", { model_name: "User" });
    expect(r.models).toHaveLength(1);
    expect(r.models[0]!.file).toBe("backend/models/User.php");
    expect(r.models[0]!.relations[0]!.target_class).toBe("Profile");
  });

  it("uses PHP imports before same-namespace fallback for unqualified parents", async () => {
    const localBase = makeClass(
      "BaseUser",
      "backend/models/BaseUser.php",
      `<?php
namespace backend\\models;
class BaseUser extends DTO {}`,
    );
    (localBase as { extends?: string[] }).extends = ["DTO"];

    const importedBase = makeClass(
      "BaseUser",
      "common/models/BaseUser.php",
      `<?php namespace common\\models; class BaseUser extends ActiveRecord {}`,
    );
    (importedBase as { extends?: string[] }).extends = ["ActiveRecord"];

    const user = makeClass(
      "User",
      "backend/models/User.php",
      `<?php
namespace backend\\models;
use common\\models\\{BaseUser, Profile};
class User extends BaseUser {}`,
    );
    (user as { extends?: string[] }).extends = ["BaseUser"];

    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp",
      symbols: [localBase, importedBase, user],
      files: [
        { path: "backend/models/BaseUser.php", language: "php", symbol_count: 1, last_modified: 0 },
        { path: "common/models/BaseUser.php", language: "php", symbol_count: 1, last_modified: 0 },
        { path: "backend/models/User.php", language: "php", symbol_count: 1, last_modified: 0 },
      ],
      created_at: 0,
      updated_at: 0,
      symbol_count: 3,
      file_count: 3,
    });

    const r = await analyzeActiveRecord("test", { model_name: "User" });
    expect(r.models).toHaveLength(1);
    expect(r.models[0]!.file).toBe("backend/models/User.php");
  });

  it("resolves relative qualified parent names against the current namespace", async () => {
    const otherBase = makeClass(
      "BaseUser",
      "common/BaseUser.php",
      `<?php namespace Common; class BaseUser extends DTO {}`,
    );
    (otherBase as { extends?: string[] }).extends = ["DTO"];

    const localBase = makeClass(
      "BaseUser",
      "backend/Models/BaseUser.php",
      `<?php namespace Backend\\Models; class BaseUser extends ActiveRecord {}`,
    );
    (localBase as { extends?: string[] }).extends = ["ActiveRecord"];

    const user = makeClass(
      "User",
      "backend/User.php",
      `<?php namespace Backend; class User extends Models\\BaseUser {}`,
    );
    (user as { extends?: string[] }).extends = ["Models\\BaseUser"];

    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp",
      symbols: [otherBase, localBase, user],
      files: [
        { path: "common/BaseUser.php", language: "php", symbol_count: 1, last_modified: 0 },
        { path: "backend/Models/BaseUser.php", language: "php", symbol_count: 1, last_modified: 0 },
        { path: "backend/User.php", language: "php", symbol_count: 1, last_modified: 0 },
      ],
      created_at: 0,
      updated_at: 0,
      symbol_count: 3,
      file_count: 3,
    });

    const r = await analyzeActiveRecord("test", { model_name: "User" });
    expect(r.models).toHaveLength(1);
    expect(r.models[0]!.file).toBe("backend/User.php");
  });

  it("falls back to legacy regex when extends metadata is absent", async () => {
    // Backward-compat: indexes built before the v2.0.0 extractor bump have no
    // `extends` field on class symbols. analyzeActiveRecord should still work
    // by falling back to source-text regex for those.
    const cls = makeClass(
      "LegacyModel",
      "models/Legacy.php",
      `<?php class LegacyModel extends ActiveRecord {}`,
    );
    // Note: NO `extends` field set on the symbol — simulating an old index.
    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp",
      symbols: [cls],
      files: [{ path: "models/Legacy.php", language: "php", symbol_count: 1, last_modified: 0 }],
      created_at: 0,
      updated_at: 0,
      symbol_count: 1,
      file_count: 1,
    });

    const r = await analyzeActiveRecord("test");
    expect(r.models).toHaveLength(1);
  });

  it("upgrades hasMany to manyMany when ->via('junction') is chained", async () => {
    const cls = makeClass(
      "Course",
      "models/Course.php",
      `<?php
class Course extends ActiveRecord {
    public function getStudents() {
        return $this->hasMany(Student::class, ['id' => 'student_id'])->via('enrollments');
    }
}`,
    );
    const getter = makeGetterMethod(
      "getStudents",
      cls.id,
      "models/Course.php",
      `public function getStudents() {
        return $this->hasMany(Student::class, ['id' => 'student_id'])->via('enrollments');
    }`,
    );

    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp",
      symbols: [cls, getter],
      files: [{ path: "models/Course.php", language: "php", symbol_count: 2, last_modified: 0 }],
      created_at: 0,
      updated_at: 0,
      symbol_count: 2,
      file_count: 1,
    });

    const r = await analyzeActiveRecord("test");
    const students = r.models[0]!.relations.find((rel) => rel.name === "students");
    expect(students).toBeDefined();
    expect(students!.type).toBe("manyMany");
    expect(students!.target_class).toBe("Student");
  });
});
