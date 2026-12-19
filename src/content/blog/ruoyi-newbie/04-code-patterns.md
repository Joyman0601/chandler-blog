---
title: "04 一页十个区域，带上网点以后还剩几个？"
description: "从区域列表的主表分页和批量回填开始，看关联表更新、租户内重名校验、远程服务注入和字段翻译分别发生在哪一步。"
pubDate: 2026-06-14
tags: ["RuoYi", "MyBatis-Plus", "Dubbo", "MapStruct", "代码分层"]
series: "ruoyi-newbie"
seriesLabel: "微服务新人踩坑实录"
---

> 系列第 4 篇。一个区域关联三个网点，直接把它们连成三行再分页，前端拿到的十行就未必是十个区域。我把分页的单位先定了下来。

## 先在已有模块里找对应的类

RuoYi 是强约定的框架，每个业务实体一套固定分层。我直接参照系统模块的样板：

```
domain/XxxEntity.java
  # 实体，继承 TenantEntity
  # （带 create_*/update_* 审计列
  #   + tenant_id）
domain/bo/XxxBo.java
  # 入参对象，@AutoMapper 映射到
  # 实体，带 Jakarta 校验注解
domain/bo/XxxQueryBo.java
  # 列表查询入参，extends PageQuery
  # （自带分页字段）
domain/vo/XxxVo.java
  # 出参对象，带翻译注解
mapper/XxxMapper.java
  # extends BaseMapperPlus<Entity, Vo>
service/IXxxService.java
service/impl/XxxServiceImpl.java
controller/XxxController.java
resources/mapper/XxxMapper.xml
```

新手最容易犯的错是「图省事，Controller 直接返回 Entity」。但 **BO / VO 分离是有用的**：
- **BO** 承载校验规则和「前端能传什么」；
- **VO** 承载「前端该看到什么」和翻译后的展示字段；
- **Entity** 是数据库的形状，不该直接暴露给前端。

三者之间用 MapStruct（`@AutoMapper`）自动转换，不用手写一堆 `set`。

> **一个构建相关的坑：** 改了字段名/类型后，MapStruct 生成的转换类需要重新生成，必须**重新构建模块**（带上 `-am` 把上游依赖也带上），否则会用到旧的映射类，出现「字段莫名没赋上」的灵异现象。

## 模式一：列表带嵌套集合，怎么避免 N+1

需求：区域列表，每个区域要带上它关联的网点集合（多对多）。

比如区域 A 有三个网点，B 有一个。如果在展开后的结果上直接取前两行，可能两行都属于 A。即使把总数改成去重计数，这一页仍然装不下 B。

我先在区域表上取一页主键，再用这一批主键查关系，按区域分组回填。这样也避开了每个区域单独查一次的 N+1。下面为了看清步骤只回填网点 ID。

```java
public TableDataInfo<BizAreaVo> queryPageList(PageQuery pageQuery) {
    // 1. 只分页查区域主表，count 不受关联表影响
    Page<BizAreaVo> page = areaMapper.selectVoPage(pageQuery.build(),
        Wrappers.<BizArea>lambdaQuery());
    List<BizAreaVo> areas = page.getRecords();
    if (areas.isEmpty()) {
        return TableDataInfo.build(page);
    }
    // 2. 收集本页所有区域 id
    List<Long> areaIds = areas.stream().map(BizAreaVo::getId).toList();
    // 3. 一条 IN 查询批量取关联，不在循环里查 N 次
    List<BizAreaSite> links = areaSiteMapper.selectList(
        Wrappers.<BizAreaSite>lambdaQuery().in(BizAreaSite::getAreaId, areaIds));
    // 4. 内存里按 areaId 分组，填回每个区域
    Map<Long, List<Long>> siteIdsByArea = links.stream().collect(
        Collectors.groupingBy(BizAreaSite::getAreaId,
            Collectors.mapping(BizAreaSite::getSiteId, Collectors.toList())));
    areas.forEach(a -> a.setSiteIds(siteIdsByArea.getOrDefault(a.getId(), List.of())));
    return TableDataInfo.build(page);
}
```

要网点名称这类详情，再拿全部 `siteId` 批量查一次网点表，同样是一条 `IN`。

> **经验：** **「分页主表」和「补充关联数据」要分开做**。JOIN 适合「一对一打平」，不适合「一对多还要分页」。批量查 + 内存组装，既绕开分页 count 问题，又避免了在循环里查库的 N+1。

## 模式二：多对多关系的「全量覆盖」更新

需求：保存「某区域关联哪些网点」，前端直接传一份完整的网点 id 列表。

最省心、最不容易出 bug 的实现是**先删后插**，而不是去 diff「哪些新增、哪些删除」：

```java
@Transactional(rollbackFor = Exception.class)
public boolean relateSites(Long areaId, List<Long> siteIds) {
    // 1. 删掉该区域所有旧关联
    areaSiteMapper.delete(Wrappers.<BizAreaSite>lambdaQuery()
        .eq(BizAreaSite::getAreaId, areaId));
    // 2. 重新插入新关联（空列表时跳过，避免插空）
    if (CollUtil.isNotEmpty(siteIds)) {
        List<BizAreaSite> list = siteIds.stream()
            .map(id -> new BizAreaSite(areaId, id))
            .collect(Collectors.toList());
        areaSiteMapper.insertBatch(list);
    }
    return true;
}
```

两个要点：
- 整个操作包在**事务**里，删一半失败要能回滚；
- **空列表也要处理**（代表「清空所有关联」），别漏了导致旧数据残留。

> **经验：** 「前端传全量、后端覆盖」的接口，**先删后插**比「精细 diff」简单得多，且不易出错。代价是几条多余的写操作，对这种低频配置型操作完全可接受——别为了省几行 SQL 把简单问题做复杂。

## 模式三：关联表不要无脑继承 `TenantEntity`

`biz_area_site` 这种**只增删、不修改**的关联表，我一开始也让它继承 `TenantEntity`，结果写库报错——因为 `TenantEntity` 带了 `update_by/update_time` 这些列，而我的关联表压根没建这些列。

**解决：** 关联表只实现 `Serializable`，按需手动加 `create_*` 审计列和 `tenant_id`，**不继承带 `update_*` 的基类**。

> **经验：** 选基类要看**表真实有哪些列**。「只增删」的关联表用精简审计列；「会被修改」的业务主表才继承完整的 `TenantEntity`。基类带的列比表多，插入/更新就会撞上「Unknown column」。

## 模式四：同租户不重名，编辑时别把自己算进去

沿用[第 1 篇](/blog/ruoyi-newbie/01-architecture/)那条经过租户拦截器的查询。新增时查有没有同名区域，编辑时还要排除当前记录。

```java
boolean exists = mapper.exists(Wrappers.<BizArea>lambdaQuery()
    .eq(BizArea::getAreaName, areaName)
    // 编辑场景排除当前记录自身；新增时 excludeId 为 null，这个条件不生效
    .ne(ObjectUtil.isNotNull(excludeId), BizArea::getId, excludeId));
if (exists) {
    throw new ServiceException("名称已存在");
}
```

- 查询范围依赖租户拦截器和表配置。这种先查后写可以提前给出错误提示，并发时两次查询也可能同时通过。若业务要求强制唯一，还要有与租户、名称和删除规则匹配的数据库约束。
- `ne(condition, ...)` 的第一个布尔参数是 MyBatis-Plus 的「条件成立才拼这段」，用它优雅地实现「新增不排除、编辑排除自己」。

## 模式五：Dubbo 字段注入，别跟 Lombok 构造器注入混用

跨模块取数据要 `@DubboReference`。但有个坑：

```java
// 错误写法：@RequiredArgsConstructor 走构造器注入，Dubbo 引用不支持
@RequiredArgsConstructor
public class BizAreaServiceImpl {
    @DubboReference private final RemoteUserService remoteUserService;
}

// 正确写法：Dubbo 引用用字段注入
public class BizAreaServiceImpl {
    @DubboReference
    private RemoteUserService remoteUserService;
}
```

> **经验：** 项目里大量用 Lombok 的 `@RequiredArgsConstructor` 做构造器注入，但 **`@DubboReference` 必须字段注入**，两者不能对同一个字段混用。

## 模式六：展示字段的翻译，交给注解

需求：列表要显示「负责人姓名」，但库里只存了「负责人用户 ID」。框架提供了序列化时自动翻译的注解：

```java
@Translation(type = TransConstant.USER_ID_TO_NICKNAME, mapper = "managerUserId")
private String managerName;   // 不用写任何查询代码，序列化时自动填充
```

**但有个重要边界：** 这个翻译发生在**响应序列化时**，所以——

> **它只能用于「展示」，不能用于「查询条件」。**

如果需求是「按负责人姓名**搜索**」，不能指望这个注解。得反过来：先把「姓名」通过 Dubbo 换成一批「用户 ID」，再作为 `IN` 条件去查。（也正是这个需求引出了[第 03 篇](/blog/ruoyi-newbie/03-remote-collaboration/)那个 Dubbo 跨模块部署的大坑。）

## 我会拿哪几行数据验这个列表

第一页放一个没有网点的区域，再放一个关联三个网点的区域。前者应该还在，后者只占一个位置。编辑第二个区域，保持名称不变，保存要能通过。换成同租户已有的名字，才应该提示重名。

还有一处得离开页面才能看到。页面上的中文标签导出以后，再原样传回来，库里会得到什么？[下一篇](/blog/ruoyi-newbie/05-dict-and-excel/)就从这个来回走一遍。
