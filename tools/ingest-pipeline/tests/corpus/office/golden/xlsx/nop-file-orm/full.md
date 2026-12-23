# 目录


|序号|表名|中文名|说明|
|-----|-----|-----|-----|
|1| | | |
|2| | | |
| | | | |
| | | | |
| | | | |
| | | | |
| | | | |
| | | | |
# 配置


|#变量名|变量值|说明|
|-----|-----|-----|
|registerShortName|true|实体名为包含包名的全类名，如果registerShortName设置为true，则也可以通过去除包名的短类名来访问实体|
|appName|nop-file|所有子模块的前缀名|
|entityPackageName|io.nop.file.dao.entity|实体对象所在的包名|
|basePackageName|io.nop.file|所有子模块的父包名|
|maven.groupId|io.github.entropy-cloud|主工程的groupId|
|maven.artifactId|nop-file|主工程的artifactId|
|maven.version|2.0.0-SNAPSHOT|主工程以及所有子模块的版本号|
|platformVersion|2.0.0-SNAPSHOT|Nop平台的版本号|
|dialect|mysql,oracle,postgresql|生成对应数据库的建表语句|
|deltaDir| | |
|useCoreModule| | |
|allowIdAsColName| | |
| | | |
| | | |
| | | |
# 域定义


|序号|名称|标准域|数据类型|长度|小数位数|Java类型|
|-----|-----|-----|-----|-----|-----|-----|
|1|userName| |VARCHAR|50| | |
|2|image| |VARCHAR|100| | |
|3|email| |VARCHAR|100| | |
|4|phone| |VARCHAR|100| | |
|5|roleId| |VARCHAR|100| | |
|6|userId| |VARCHAR|50| | |
|7|deptId| |VARCHAR|50| | |
|8|boolFlag| |TINYINT| | | |
|9|json-1000|json|VARCHAR|1| | |
|10|remark| |VARCHAR|1| | |
|11|version| |INTEGER| | | |
|12|createTime| |TIMESTAMP| | | |
|13|createdBy| |VARCHAR|50| | |
|14|updateTime| |TIMESTAMP| | | |
|15|updatedBy| |VARCHAR|50| | |
|16|delFlag|boolFlag|TINYINT| | | |
| | | | | | | |
| | | | | | | |
# 字典定义


| |名称|名称| | |值类型| |
|-----|-----|-----|-----|-----|-----|-----|
| |中文名| | | |英文名| |
| |描述| | | | | |
| |字典项| | | | | |
| |序号|值|名称|代码|英文名|描述|
| | | | | | | |
| | | | | | | |
| | | | | | | |
| | | | | | | |
| | | | | | | |
| | | | | | | |
| | | | | | | |
| | | | | | | |
# nop_file_record


|表名|表名|表名|nop_file_record|nop_file_record|nop_file_record|nop_file_record|nop_file_record|对象名|io.nop.file.dao.entity.NopFileRecord|io.nop.file.dao.entity.NopFileRecord|io.nop.file.dao.entity.NopFileRecord|io.nop.file.dao.entity.NopFileRecord|io.nop.file.dao.entity.NopFileRecord|io.nop.file.dao.entity.NopFileRecord| | | |
|-----|-----|-----|-----|-----|-----|-----|-----|-----|-----|-----|-----|-----|-----|-----|-----|-----|-----|
|中文名| | |文件记录| | | | |英文名|File Record| | | | | | | | |
|标签| | |gid| | | | |所属模块| | | | | | | | | |
|备注| | | | | | | | | | | | | | | | | |
| | | | | | | | | | | | | | | | | | |
|字段列表| | | | | | | | | | | | | | | | | |
|编号|主键|标签|字段名|控件|显示|英文名|中文名|数据域|标准域|非空|类型|长度|小数位数|字典|缺省值|备注|扩展配置|
|1|PK|var|FILE_ID| | |File ID|文件ID| | |M|VARCHAR|50| | | | | |
|2| | |FILE_NAME| | |File Name|文件名| | | |VARCHAR|300| | | | | |
|3| |var|FILE_PATH| | |File Path|文件路径| | |M|VARCHAR|2000| | | | | |
|4| | |FILE_EXT| | |File Ext|扩展名| | | |VARCHAR|50| | | | | |
|5| | |MIME_TYPE| | |Mime Type|内容类型| | |M|VARCHAR|100| | | | | |
|6| | |FILE_LENGTH| | |File Length|文件长度| | | |BIGINT| | | | | | |
|7| | |FILE_LAST_MODIFIED| | |Last Modified|文件修改时间| | | |TIMESTAMP| | | | | | |
|8| | |BIZ_OBJ_NAME| | |BizObjName|对象名| | | |VARCHAR|200| | | | | |
|9| |var|BIZ_OBJ_ID| | |BizObjId|对象ID| | | |VARCHAR|200| | | | | |
|10| | |FIELD_NAME| | |Field Name|字段名| | | |VARCHAR|100| | | | | |
|11| | |FILE_HASH| | |File Hash|文件摘要| | | |VARCHAR|200| | | | | |
|12| |var|ORIGIN_FILE_ID| | |Original File ID|原始文件ID| | |M|VARCHAR|50| | | |原始文件ID，用于跟踪哪些文件是从同一个文件复制而来| |
|13| | |IS_PUBLIC| | |Is Public|是否允许公开访问| | |M|BOOLEAN| | | | | | |
|14| | |DEL_FLAG| |X|Deleted|删除标识|delFlag|boolFlag|M|TINYINT| | | | | | |
|15| | |CREATED_BY| | |Created By|创建人|createdBy| |M|VARCHAR|50| | | | | |
|16| | |CREATE_TIME| | |Create Time|创建时间|createTime| |M|TIMESTAMP| | | | | | |
|17| | |REMARK| | |Remark|备注| | | |VARCHAR|200| | | | | |
| | | | | | | | | | | | | | | | | | |
| | | | | | | | | | | | | | | | | | |
| | | | | | | | | | | | | | | | | | |
|关联列表| | | | | | | | | | | | | | | | | |
| |属性名| | | | | |关联属性名| | | | |关联对象| | | | | |
| |中文名| | | | | |英文名| | | | |关联类型| | | | | |
| |关联中文名| | | | | |关联英文名| | | | |忽略依赖| | | | | |
| |备注| | | | | |排序条件| | | | |标签| | | | | |
| |关联条件| | | | | | | | | | | | | | | | |
| |序号|左属性| | | |左值|右属性| | |右值| | | | | | | |
| | | | | | | | | | | | | | | | | | |
| | | | | | | | | | | | | | | | | | |
| | | | | | | | | | | | | | | | | | |
| | | | | | | | | | | | | | | | | | |
|唯一键列表| | | | | | | | | | | | | | | | | |
|序号|唯一键名| |字段列表| | |中文名|英文名|数据库约束名| | | |注释| | | | | |
| | | | | | | | | | | | | | | | | | |
| | | | | | | | | | | | | | | | | | |
|别名列表| | | | | | | | | | | | | | | | | |
|序号|名称| |属性路径| | |中文名|英文名|数据类型| |标签| | | | | | | |
| | | | | | | | | | | | | | | | | | |
